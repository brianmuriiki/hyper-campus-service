import {Router} from 'express'
import {pool} from '../db.js'
import {authenticate} from '../auth.js'
export const analysisRouter=Router();analysisRouter.use(authenticate)
analysisRouter.get('/study-time/day',async(req,res,next)=>{try{const days=Math.min(90,Math.max(1,Number(req.query.days)||7));const {rows}=await pool.query(`SELECT activity_date::text AS day,seconds FROM study_activity WHERE user_id=$1 AND activity_date>=CURRENT_DATE-$2::int ORDER BY activity_date`,[req.auth.sub,days]);res.json({days:rows})}catch(e){next(e)}})
analysisRouter.get('/study-time/unit',async(req,res,next)=>{try{const {rows}=await pool.query(`SELECT u.id AS unit_id,u.name,sum(a.seconds)::bigint AS seconds FROM study_activity a JOIN units u ON u.id=a.unit_id WHERE a.user_id=$1 GROUP BY u.id,u.name ORDER BY seconds DESC`,[req.auth.sub]);res.json({units:rows})}catch(e){next(e)}})
