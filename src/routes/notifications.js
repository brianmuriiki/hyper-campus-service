import { Router } from 'express'
import { pool } from '../db.js'
import { authenticate } from '../auth.js'
import { ApiError } from '../errors.js'

export const notificationsRouter=Router()
notificationsRouter.use(authenticate)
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
