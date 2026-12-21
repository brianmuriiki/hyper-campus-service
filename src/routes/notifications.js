import { Router } from 'express'
import { pool } from '../db.js'
import { authenticate } from '../auth.js'
import { ApiError } from '../errors.js'
import { pushToUsers } from '../push.js'

export const notificationsRouter=Router()
notificationsRouter.use(authenticate)
notificationsRouter.get('/preferences',async(req,res,next)=>{try{
  const {rows}=await pool.query(`INSERT INTO notification_preferences(user_id) VALUES($1) ON CONFLICT(user_id) DO UPDATE SET user_id=EXCLUDED.user_id RETURNING allow_push,announcements,discussion_messages`,[req.auth.sub]);res.json({preferences:rows[0]})
}catch(e){next(e)}})
notificationsRouter.put('/preferences',async(req,res,next)=>{try{
  const {allowPush,announcements,discussionMessages}=req.body||{}
  if(typeof allowPush!=='boolean'||typeof announcements!=='boolean'||typeof discussionMessages!=='boolean')throw new ApiError(400,'invalid_notification_preferences','Choose whether to allow notifications and which types to receive.')
  const {rows}=await pool.query(`INSERT INTO notification_preferences(user_id,allow_push,announcements,discussion_messages) VALUES($1,$2,$3,$4) ON CONFLICT(user_id) DO UPDATE SET allow_push=EXCLUDED.allow_push,announcements=EXCLUDED.announcements,discussion_messages=EXCLUDED.discussion_messages,updated_at=now() RETURNING allow_push,announcements,discussion_messages`,[req.auth.sub,allowPush,announcements,discussionMessages]);res.json({preferences:rows[0]})
}catch(e){next(e)}})
notificationsRouter.post('/devices',async(req,res,next)=>{try{
  const token=String(req.body?.token||'').trim();const platform=req.body?.platform
  if(!/^ExponentPushToken\[.+\]$/.test(token)||!['android','ios'].includes(platform))throw new ApiError(400,'invalid_push_device','A valid Expo push token and mobile platform are required.')
  await pool.query(`INSERT INTO notification_devices(user_id,expo_push_token,platform) VALUES($1,$2,$3) ON CONFLICT(expo_push_token) DO UPDATE SET user_id=EXCLUDED.user_id,platform=EXCLUDED.platform,updated_at=now()`,[req.auth.sub,token,platform]);res.status(204).end()
}catch(e){next(e)}})
notificationsRouter.delete('/devices/:token',async(req,res,next)=>{try{
  await pool.query('DELETE FROM notification_devices WHERE user_id=$1 AND expo_push_token=$2',[req.auth.sub,req.params.token]);res.status(204).end()
}catch(e){next(e)}})
notificationsRouter.get('/',async(req,res,next)=>{try{
  const {rows}=await pool.query(`SELECT n.*, coalesce(json_agg(json_build_object('user_id',nr.user_id)) FILTER(WHERE nr.user_id IS NOT NULL),'[]') AS notification_reads
    FROM notifications n LEFT JOIN notification_reads nr ON nr.notification_id=n.id AND nr.user_id=$1
    WHERE (n.audience->>'type'='all' OR n.audience->>'user_id'=$1::text OR
      (n.audience->>'type'='campus' AND n.audience->>'campus'=(SELECT campus FROM users WHERE id=$1)) OR
      (n.audience->>'type'='cohort' AND n.audience->>'year'=(SELECT year_of_study::text FROM users WHERE id=$1) AND lower(n.audience->>'course')=lower((SELECT course FROM users WHERE id=$1))))
    GROUP BY n.id ORDER BY n.created_at DESC LIMIT 50`,[req.auth.sub]);res.json({notifications:rows})
}catch(e){next(e)}})
notificationsRouter.post('/:notificationId/read',async(req,res,next)=>{try{
  const {rows}=await pool.query(`SELECT id FROM notifications WHERE id=$1 AND (audience->>'type'='all' OR audience->>'user_id'=$2::uuid::text OR audience->>'type'='campus' AND audience->>'campus'=(SELECT campus FROM users WHERE id=$2) OR audience->>'type'='cohort' AND audience->>'year'=(SELECT year_of_study::text FROM users WHERE id=$2) AND lower(audience->>'course')=lower((SELECT course FROM users WHERE id=$2)))`,[req.params.notificationId,req.auth.sub]);
  if(!rows[0])throw new ApiError(404,'notification_not_found','Notification not found.')
  await pool.query('INSERT INTO notification_reads(notification_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[rows[0].id,req.auth.sub]);res.status(204).end()
}catch(e){next(e)}})

export async function sendAnnouncementPush(notification) {
  const { rows } = await pool.query(`SELECT id FROM users u WHERE
    ($1->>'type'='all') OR ($1->>'type'='user' AND u.id::text=$1->>'user_id') OR
    ($1->>'type'='campus' AND u.campus=$1->>'campus') OR
    ($1->>'type'='cohort' AND u.year_of_study=($1->>'year')::int AND lower(u.course)=lower($1->>'course'))`, [notification.audience])
  return pushToUsers(pool, rows.map((row) => row.id), { title: notification.title, body: notification.body, data: { type: 'announcement', notificationId: notification.id }, preference: 'announcements' })
}
