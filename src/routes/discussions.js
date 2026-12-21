import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { pool } from '../db.js'
import { authenticate } from '../auth.js'
import { ApiError } from '../errors.js'
import { pushToUsers } from '../push.js'

export const discussionsRouter = Router()
discussionsRouter.use(authenticate)

async function roomAccess(roomId, userId) {
  const { rows } = await pool.query(
    `SELECT r.*, u.role AS user_role, u.moderator_scope, u.year_of_study AS user_year, u.course AS user_course
     FROM discussion_rooms r JOIN users u ON u.id=$2
     WHERE r.id=$1 AND (r.type='auto' AND r.year=u.year_of_study AND lower(r.course)=lower(u.course)
       OR EXISTS (SELECT 1 FROM room_members m WHERE m.room_id=r.id AND m.user_id=u.id))`, [roomId,userId],
  )
  if (!rows[0]) throw new ApiError(404, 'room_not_found', 'Discussion room not found.')
  return rows[0]
}
function canModerate(room) {
  if (room.user_role === 'admin') return true
  return room.user_role === 'moderator' && Number(room.moderator_scope?.year) === Number(room.year) &&
    String(room.moderator_scope?.course || '').toLowerCase() === String(room.course).toLowerCase()
}

discussionsRouter.get('/rooms', async (req,res,next) => {
  try {
    const year=Number(req.query.year)
    const course=String(req.query.course || '')
    const { rows }=await pool.query(
      `SELECT r.*, count(m.user_id)::int AS member_count FROM discussion_rooms r
       LEFT JOIN room_members m ON m.room_id=r.id
       WHERE r.year=$1 AND lower(r.course)=lower($2) AND
       (r.type='auto' OR EXISTS(SELECT 1 FROM room_members mine WHERE mine.room_id=r.id AND mine.user_id=$3))
       GROUP BY r.id ORDER BY r.type,r.created_at`,[year,course,req.auth.sub])
    res.json({rooms:rows})
  } catch(e){next(e)}
})

discussionsRouter.get('/auto-room', async(req,res,next)=>{
  try {
    const {rows:users}=await pool.query('SELECT year_of_study,course FROM users WHERE id=$1',[req.auth.sub])
    const user=users[0]
    if(!user?.year_of_study || !user.course) throw new ApiError(400,'profile_incomplete','Complete your course and year before joining discussions.')
    const {rows}=await pool.query(
      `INSERT INTO discussion_rooms (id,name,type,year,course,created_by)
       VALUES ($1,$2,'auto',$3,$4,$5)
       ON CONFLICT DO NOTHING RETURNING *`,[randomUUID(),`${user.course} · Year ${user.year_of_study}`,user.year_of_study,user.course,req.auth.sub])
    if(rows[0]) return res.json({room:rows[0]})
    const found=await pool.query(`SELECT * FROM discussion_rooms WHERE type='auto' AND year=$1 AND lower(course)=lower($2) LIMIT 1`,[user.year_of_study,user.course])
    if(!found.rows[0]) {
      const created=await pool.query(`INSERT INTO discussion_rooms(name,type,year,course,created_by) VALUES($1,'auto',$2,$3,$4) RETURNING *`,[`${user.course} · Year ${user.year_of_study}`,user.year_of_study,user.course,req.auth.sub])
      return res.json({room:created.rows[0]})
    }
    res.json({room:found.rows[0]})
  }catch(e){next(e)}
})

discussionsRouter.post('/rooms',async(req,res,next)=>{
  const client=await pool.connect()
  try {
    const name=String(req.body?.name || '').trim()
    const memberIds=Array.isArray(req.body?.memberIds)?[...new Set(req.body.memberIds)]:[]
    if(!name || name.length>100) throw new ApiError(400,'invalid_room','Room name is required and must be under 100 characters.')
    const {rows:users}=await client.query('SELECT year_of_study,course FROM users WHERE id=$1',[req.auth.sub])
    const user=users[0]
    if(!user?.year_of_study || !user.course) throw new ApiError(400,'profile_incomplete','Complete your student profile first.')
    await client.query('BEGIN')
    const {rows}=await client.query(`INSERT INTO discussion_rooms(name,type,year,course,created_by) VALUES($1,'custom',$2,$3,$4) RETURNING *`,[name,user.year_of_study,user.course,req.auth.sub])
    const room=rows[0]
    const ids=[req.auth.sub]
    if(memberIds.length) {
      const matched=await client.query(`SELECT id FROM users WHERE id=ANY($1::uuid[]) AND year_of_study=$2 AND lower(course)=lower($3)`,[memberIds,user.year_of_study,user.course])
      if(matched.rowCount!==memberIds.length) throw new ApiError(400,'invalid_members','All selected members must belong to your course and year.')
    }
    await client.query('INSERT INTO room_members(room_id,user_id) SELECT $1, unnest($2::uuid[])',[room.id,ids])
    for (const invitedId of memberIds) {
      await client.query(`INSERT INTO room_invites(room_id,invited_user_id,invited_by) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[room.id,invitedId,req.auth.sub])
    }
    await client.query('COMMIT')
    res.status(201).json({room})
  }catch(e){await client.query('ROLLBACK').catch(()=>{});next(e)}finally{client.release()}
})

discussionsRouter.get('/rooms/:roomId',async(req,res,next)=>{try{res.json({room:await roomAccess(req.params.roomId,req.auth.sub)})}catch(e){next(e)}})
discussionsRouter.patch('/rooms/:roomId',async(req,res,next)=>{
  try {
    const room=await roomAccess(req.params.roomId,req.auth.sub)
    if(room.created_by!==req.auth.sub && !canModerate(room)) throw new ApiError(403,'forbidden','Only the room creator or a cohort moderator can close this room.')
    const {rows}=await pool.query('UPDATE discussion_rooms SET closed=$2 WHERE id=$1 RETURNING *',[room.id,Boolean(req.body?.closed)])
    res.json({room:rows[0]})
  }catch(e){next(e)}
})
discussionsRouter.delete('/rooms/:roomId',async(req,res,next)=>{
  try {
    const room=await roomAccess(req.params.roomId,req.auth.sub)
    if(room.created_by!==req.auth.sub && room.user_role!=='admin') throw new ApiError(403,'forbidden','Only the room creator or an admin can delete this room.')
    await pool.query("DELETE FROM discussion_rooms WHERE id=$1 AND type='custom'",[room.id]);res.status(204).end()
  }catch(e){next(e)}
})

discussionsRouter.get('/rooms/:roomId/messages',async(req,res,next)=>{
  try {
    await roomAccess(req.params.roomId,req.auth.sub)
    const {rows}=await pool.query(`SELECT m.*,json_build_object('name',u.name,'profile_picture_url',u.profile_picture_url) AS users,
        COALESCE((SELECT json_agg(json_build_object('id',reader.id,'name',reader.name,'read_at',r.read_at) ORDER BY r.read_at)
          FROM discussion_message_reads r JOIN users reader ON reader.id=r.user_id
          WHERE r.message_id=m.id AND r.user_id<>m.user_id),'[]'::json) AS read_by
      FROM room_messages m JOIN users u ON u.id=m.user_id WHERE m.room_id=$1 ORDER BY m.created_at LIMIT 500`,[req.params.roomId])
    res.json({messages:rows})
  }catch(e){next(e)}
})
discussionsRouter.post('/rooms/:roomId/read',async(req,res,next)=>{
  try {
    const room=await roomAccess(req.params.roomId,req.auth.sub)
    const {rowCount}=await pool.query(`INSERT INTO discussion_message_reads(message_id,user_id)
      SELECT id,$2 FROM room_messages WHERE room_id=$1 AND user_id<>$2
      ORDER BY created_at LIMIT 500 ON CONFLICT(message_id,user_id) DO NOTHING`,[room.id,req.auth.sub])
    res.json({markedRead:rowCount})
  }catch(e){next(e)}
})
discussionsRouter.post('/rooms/:roomId/messages',async(req,res,next)=>{
  try {
    const room=await roomAccess(req.params.roomId,req.auth.sub)
    const content=String(req.body?.content || '').trim()
    if(room.closed) throw new ApiError(403,'room_closed','This room is closed.')
    if(!content || content.length>5000) throw new ApiError(400,'invalid_message','Message must be under 5,000 characters.')
    const muted=await pool.query('SELECT 1 FROM room_mutes WHERE room_id=$1 AND user_id=$2',[room.id,req.auth.sub])
    if(muted.rowCount) throw new ApiError(403,'muted','You cannot send messages in this room.')
    const {rows}=await pool.query(`INSERT INTO room_messages(room_id,user_id,content) VALUES($1,$2,$3) RETURNING *`,[room.id,req.auth.sub,content])
    const recipients=await pool.query(`SELECT DISTINCT u.id FROM users u JOIN discussion_rooms r ON r.id=$1
      WHERE u.id<>$2 AND ((r.type='auto' AND u.year_of_study=r.year AND lower(u.course)=lower(r.course)) OR EXISTS(SELECT 1 FROM room_members rm WHERE rm.room_id=r.id AND rm.user_id=u.id))`,[room.id,req.auth.sub])
    void pushToUsers(pool,recipients.rows.map((recipient)=>recipient.id),{title:`New message in ${room.name}`,body:content.length>140?`${content.slice(0,137)}…`:content,data:{type:'discussion',roomId:room.id,messageId:rows[0].id},preference:'discussion_messages'}).catch((error)=>console.warn('Discussion push delivery failed:',error?.message||error))
    res.status(201).json({message:rows[0]})
  }catch(e){next(e)}
})
discussionsRouter.delete('/messages/:messageId',async(req,res,next)=>{
  try {
    const {rows}=await pool.query(`SELECT m.*,r.created_by,r.year,r.course,u.role,u.moderator_scope FROM room_messages m JOIN discussion_rooms r ON r.id=m.room_id JOIN users u ON u.id=$2 WHERE m.id=$1`,[req.params.messageId,req.auth.sub])
    const m=rows[0]
    if(!m) throw new ApiError(404,'message_not_found','Message not found.')
    await roomAccess(m.room_id,req.auth.sub)
    if(m.user_id!==req.auth.sub && m.created_by!==req.auth.sub && !canModerate({user_role:m.role,moderator_scope:m.moderator_scope,year:m.year,course:m.course})) throw new ApiError(403,'forbidden','You cannot delete this message.')
    await pool.query('DELETE FROM room_messages WHERE id=$1',[m.id]);res.status(204).end()
  }catch(e){next(e)}
})

discussionsRouter.get('/cohort-members',async(req,res,next)=>{
  try {
    const {rows:user}=await pool.query('SELECT year_of_study,course FROM users WHERE id=$1',[req.auth.sub])
    if(Number(req.query.year)!==user[0]?.year_of_study || String(req.query.course).toLowerCase()!==String(user[0]?.course).toLowerCase()) throw new ApiError(403,'wrong_cohort','You can only list members of your own cohort.')
    const {rows}=await pool.query(`SELECT id,name,profile_picture_url,year_of_study,course FROM users WHERE year_of_study=$1 AND lower(course)=lower($2) ORDER BY name`,[req.query.year,req.query.course])
    res.json({members:rows})
  }catch(e){next(e)}
})
discussionsRouter.post('/rooms/:roomId/members',async(req,res,next)=>{
  try {
    const room=await roomAccess(req.params.roomId,req.auth.sub)
    if(room.type!=='custom' || (room.created_by!==req.auth.sub && !canModerate(room))) throw new ApiError(403,'forbidden','You cannot add members to this room.')
    const ids=[...new Set(req.body?.memberIds||[])].filter(id=>id!==req.auth.sub)
    const {rows}=await pool.query(`SELECT id FROM users WHERE id=ANY($1::uuid[]) AND year_of_study=$2 AND lower(course)=lower($3)`,[ids,room.year,room.course])
    if(rows.length!==ids.length) throw new ApiError(400,'invalid_members','All members must belong to this room cohort.')
    for(const userId of ids) await pool.query(`INSERT INTO room_invites(room_id,invited_user_id,invited_by) VALUES($1,$2,$3) ON CONFLICT(room_id,invited_user_id) DO UPDATE SET invited_by=EXCLUDED.invited_by,status='pending',created_at=now()`,[room.id,userId,req.auth.sub])
    res.status(204).end()
  }catch(e){next(e)}
})
discussionsRouter.post('/rooms/:roomId/mutes',async(req,res,next)=>{
  try {
    const room=await roomAccess(req.params.roomId,req.auth.sub)
    if(!canModerate(room)) throw new ApiError(403,'forbidden','Only cohort moderators can mute members.')
    await pool.query('INSERT INTO room_mutes(room_id,user_id,muted_by) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[room.id,req.body?.userId,req.auth.sub]);res.status(204).end()
  }catch(e){next(e)}
})
discussionsRouter.get('/rooms/:roomId/mutes',async(req,res,next)=>{
  try{const room=await roomAccess(req.params.roomId,req.auth.sub);if(!canModerate(room))throw new ApiError(403,'forbidden','Only cohort moderators can view muted members.');const {rows}=await pool.query(`SELECT m.user_id,u.name FROM room_mutes m JOIN users u ON u.id=m.user_id WHERE m.room_id=$1 ORDER BY u.name`,[room.id]);res.json({mutes:rows})}catch(e){next(e)}
})
discussionsRouter.delete('/rooms/:roomId/mutes/:userId',async(req,res,next)=>{
  try {
    const room=await roomAccess(req.params.roomId,req.auth.sub)
    if(!canModerate(room)) throw new ApiError(403,'forbidden','Only cohort moderators can unmute members.')
    await pool.query('DELETE FROM room_mutes WHERE room_id=$1 AND user_id=$2',[room.id,req.params.userId]);res.status(204).end()
  }catch(e){next(e)}
})

discussionsRouter.get('/invites',async(req,res,next)=>{
  try{const {rows}=await pool.query(`SELECT i.id,i.status,i.created_at,json_build_object('id',r.id,'name',r.name) AS discussion_rooms,json_build_object('name',u.name) AS users FROM room_invites i JOIN discussion_rooms r ON r.id=i.room_id JOIN users u ON u.id=i.invited_by WHERE i.invited_user_id=$1 AND i.status='pending' ORDER BY i.created_at DESC`,[req.auth.sub]);res.json({invites:rows})}catch(e){next(e)}
})
discussionsRouter.patch('/invites/:inviteId',async(req,res,next)=>{
  try{const status=req.body?.status;if(!['accepted','declined'].includes(status))throw new ApiError(400,'invalid_status','Choose accepted or declined.');const c=await pool.connect();try{await c.query('BEGIN');const {rows}=await c.query(`UPDATE room_invites SET status=$2 WHERE id=$1 AND invited_user_id=$3 RETURNING room_id`,[req.params.inviteId,status,req.auth.sub]);if(!rows[0])throw new ApiError(404,'invite_not_found','Invite not found.');if(status==='accepted')await c.query('INSERT INTO room_members(room_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[rows[0].room_id,req.auth.sub]);await c.query('COMMIT');res.status(204).end()}catch(err){await c.query('ROLLBACK');throw err}finally{c.release()}}catch(e){next(e)}
})

discussionsRouter.post('/rooms/:roomId/presence',async(req,res,next)=>{try{await roomAccess(req.params.roomId,req.auth.sub);await pool.query(`INSERT INTO room_presence(room_id,user_id,last_seen_at) VALUES($1,$2,now()) ON CONFLICT(room_id,user_id) DO UPDATE SET last_seen_at=now()`,[req.params.roomId,req.auth.sub]);res.status(204).end()}catch(e){next(e)}})
discussionsRouter.get('/rooms/:roomId/presence',async(req,res,next)=>{try{await roomAccess(req.params.roomId,req.auth.sub);const {rows}=await pool.query(`SELECT u.id,u.name FROM room_presence p JOIN users u ON u.id=p.user_id WHERE p.room_id=$1 AND p.last_seen_at>now()-interval '90 seconds'`,[req.params.roomId]);res.json({users:rows})}catch(e){next(e)}})

discussionsRouter.get('/rooms/:roomId/call',async(req,res,next)=>{try{await roomAccess(req.params.roomId,req.auth.sub);const {rows}=await pool.query(`SELECT c.*,json_build_object('name',u.name) AS users FROM room_calls c JOIN users u ON u.id=c.started_by WHERE c.room_id=$1`,[req.params.roomId]);res.json({call:rows[0]||null})}catch(e){next(e)}})
discussionsRouter.post('/rooms/:roomId/call',async(req,res,next)=>{try{await roomAccess(req.params.roomId,req.auth.sub);const meetUrl=req.body?.meetUrl||null;if(meetUrl&&(!/^https:\/\/meet\.google\.com\/[a-z0-9-]+(?:\?.*)?$/i.test(meetUrl)))throw new ApiError(400,'invalid_meet_url','Enter a valid Google Meet link.');const {rows}=await pool.query(`INSERT INTO room_calls(room_id,started_by,meet_url) VALUES($1,$2,$3) ON CONFLICT(room_id) DO UPDATE SET started_by=EXCLUDED.started_by,meet_url=EXCLUDED.meet_url,started_at=now() RETURNING *`,[req.params.roomId,req.auth.sub,meetUrl]);res.json({call:rows[0]})}catch(e){next(e)}})
discussionsRouter.delete('/rooms/:roomId/call',async(req,res,next)=>{try{await roomAccess(req.params.roomId,req.auth.sub);await pool.query('DELETE FROM room_calls WHERE room_id=$1',[req.params.roomId]);res.status(204).end()}catch(e){next(e)}})
