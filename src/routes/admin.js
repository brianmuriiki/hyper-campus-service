import {Router} from 'express'
import {pool} from '../db.js'
import {authenticate} from '../auth.js'
import {ApiError} from '../errors.js'
import {sendAnnouncementPush} from './notifications.js'

export const adminRouter=Router();adminRouter.use(authenticate)
adminRouter.use(async(req,_res,next)=>{try{const {rows}=await pool.query('SELECT role FROM users WHERE id=$1',[req.auth.sub]);if(rows[0]?.role!=='admin')throw new ApiError(403,'admin_required','Administrator access is required.');next()}catch(e){next(e)}})

adminRouter.get('/users',async(req,res,next)=>{try{
  const q=String(req.query.search||'').trim();const course=String(req.query.course||'').trim();const status=String(req.query.status||'').trim();const role=String(req.query.role||'').trim()
  const {rows}=await pool.query(`SELECT id,name,email,student_email,role,status,moderator_scope,year_of_study,course,campus,admission_number,created_at FROM users
    WHERE ($1='' OR name ILIKE '%'||$1||'%' OR email ILIKE '%'||$1||'%' OR admission_number ILIKE '%'||$1||'%')
    AND ($2='' OR course ILIKE '%'||$2||'%') AND ($3='' OR status=$3) AND ($4='' OR role=$4)
    ORDER BY created_at DESC LIMIT 100`,[q,course,status,role]);res.json({users:rows})
}catch(e){next(e)}})

adminRouter.get('/complaints',async(req,res,next)=>{try{
  const status=String(req.query.status||'').trim()
  if(status&&!['open','resolved'].includes(status))throw new ApiError(400,'invalid_complaint_status','Invalid complaint status.')
  const {rows}=await pool.query(`SELECT c.id,c.user_id,c.message,c.status,c.created_at,c.resolved_at,u.name AS user_name,u.email AS user_email,u.campus,u.course
    FROM support_complaints c JOIN users u ON u.id=c.user_id
    WHERE ($1='' OR c.status=$1) ORDER BY c.created_at DESC LIMIT 200`,[status]);res.json({complaints:rows})
}catch(e){next(e)}})

adminRouter.patch('/complaints/:complaintId/status',async(req,res,next)=>{try{
  const status=req.body?.status
  if(!['open','resolved'].includes(status))throw new ApiError(400,'invalid_complaint_status','Status must be open or resolved.')
  const {rows}=await pool.query(`UPDATE support_complaints SET status=$2,resolved_at=CASE WHEN $2='resolved' THEN coalesce(resolved_at,now()) ELSE NULL END WHERE id=$1 RETURNING id,status,resolved_at`,[req.params.complaintId,status])
  if(!rows[0])throw new ApiError(404,'complaint_not_found','Complaint not found.')
  res.json({complaint:rows[0]})
}catch(e){next(e)}})

adminRouter.patch('/users/:userId/status',async(req,res,next)=>{try{
  const status=req.body?.status;const reason=String(req.body?.reason||'').slice(0,500);if(!['active','suspended','banned'].includes(status))throw new ApiError(400,'invalid_status','Invalid user status.')
  const client=await pool.connect();try{await client.query('BEGIN');const {rows}=await client.query('UPDATE users SET status=$2,updated_at=now() WHERE id=$1 RETURNING id,status',[req.params.userId,status]);if(!rows[0])throw new ApiError(404,'user_not_found','User not found.');const action=status==='active'?'reinstate':status==='banned'?'ban':'suspend';await client.query('INSERT INTO moderation_log(actor_id,target_user_id,action,reason) VALUES($1,$2,$3,$4)',[req.auth.sub,rows[0].id,action,reason]);if(status!=='active')await client.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[rows[0].id]);await client.query('COMMIT');res.json({user:rows[0]})}catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
}catch(e){next(e)}})

adminRouter.patch('/users/:userId/moderator',async(req,res,next)=>{try{
  const year=Number(req.body?.year);const course=String(req.body?.course||'').trim();if(!Number.isInteger(year)||year<1||year>8||!course)throw new ApiError(400,'invalid_scope','Moderator course and year are required.')
  const client=await pool.connect();try{await client.query('BEGIN');const {rows}=await client.query(`UPDATE users SET role='moderator',moderator_scope=$2,updated_at=now() WHERE id=$1 RETURNING id`,[req.params.userId,JSON.stringify({year,course})]);if(!rows[0])throw new ApiError(404,'user_not_found','User not found.');await client.query(`INSERT INTO moderation_log(actor_id,target_user_id,action,details) VALUES($1,$2,'promote_moderator',$3::jsonb)`,[req.auth.sub,rows[0].id,JSON.stringify({year,course})]);await client.query(`INSERT INTO notifications(author_id,title,body,audience) VALUES($1,'You are now a moderator',$2,$3::jsonb)`,[req.auth.sub,`You have been promoted to moderator for Year ${year} ${course}.`,JSON.stringify({type:'user',user_id:rows[0].id})]);await client.query('COMMIT');res.json({success:true})}catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
}catch(e){next(e)}})
adminRouter.delete('/users/:userId/moderator',async(req,res,next)=>{try{const client=await pool.connect();try{await client.query('BEGIN');const {rows}=await client.query(`UPDATE users SET role='student',moderator_scope=NULL,updated_at=now() WHERE id=$1 AND role='moderator' RETURNING id`,[req.params.userId]);if(!rows[0])throw new ApiError(404,'moderator_not_found','Moderator not found.');await client.query(`INSERT INTO moderation_log(actor_id,target_user_id,action) VALUES($1,$2,'demote_moderator')`,[req.auth.sub,rows[0].id]);await client.query('COMMIT');res.status(204).end()}catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}}catch(e){next(e)}})

adminRouter.get('/metrics',async(_req,res,next)=>{try{const {rows}=await pool.query(`SELECT (SELECT count(*) FROM users)::int AS total_users,(SELECT count(*) FROM units)::int AS total_units,(SELECT count(*) FROM files)::int AS total_files,(SELECT count(*) FROM files WHERE ingestion_status='pending')::int AS files_pending,(SELECT count(*) FROM files WHERE ingestion_status='processing')::int AS files_processing,(SELECT count(*) FROM files WHERE ingestion_status='ready')::int AS files_ready,(SELECT count(*) FROM files WHERE ingestion_status='failed')::int AS files_failed,(SELECT count(DISTINCT user_id) FROM chat_sessions WHERE last_active_at>now()-interval '24 hours')::int AS active_chat_users_24h,(SELECT count(*) FROM discussion_rooms)::int AS total_rooms`);res.json({metrics:rows[0]})}catch(e){next(e)}})
adminRouter.get('/moderation-log',async(_req,res,next)=>{try{const {rows}=await pool.query(`SELECT l.*,a.name AS actor_name,t.name AS target_name FROM moderation_log l LEFT JOIN users a ON a.id=l.actor_id LEFT JOIN users t ON t.id=l.target_user_id ORDER BY l.created_at DESC LIMIT 250`);res.json({log:rows})}catch(e){next(e)}})
adminRouter.post('/notifications',async(req,res,next)=>{try{
  const title=String(req.body?.title||'').trim();const body=String(req.body?.body||'').trim();const audience=req.body?.audience||{type:'all'}
  if(!title||title.length>160||!body||body.length>5000)throw new ApiError(400,'invalid_notification','Title and body are required.')
  if(!['all','campus','cohort','user'].includes(audience.type))throw new ApiError(400,'invalid_audience','Invalid notification audience.')
  if(audience.type==='campus' && (typeof audience.campus!=='string'||!audience.campus.trim()))throw new ApiError(400,'invalid_audience','Campus audience requires a campus name.')
  if(audience.type==='cohort' && (!Number.isInteger(Number(audience.year))||Number(audience.year)<1||Number(audience.year)>8||typeof audience.course!=='string'||!audience.course.trim()))throw new ApiError(400,'invalid_audience','Cohort audience requires a valid year and course.')
  if(audience.type==='user' && typeof audience.user_id!=='string')throw new ApiError(400,'invalid_audience','User audience requires a user ID.')
  const {rows}=await pool.query(`INSERT INTO notifications(author_id,title,body,audience) VALUES($1,$2,$3,$4::jsonb) RETURNING *`,[req.auth.sub,title,body,JSON.stringify(audience)])
  void sendAnnouncementPush(rows[0]).then((push)=>console.info(`Announcement ${rows[0].id}: push sent ${push.sent}, failed ${push.failed}`)).catch((error)=>console.warn('Announcement push delivery failed:',error?.message||error))
  res.status(201).json({notification:rows[0],push:{queued:true}})
}catch(e){next(e)}})
