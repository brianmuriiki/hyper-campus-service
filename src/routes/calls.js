import {Router} from 'express'
import {pool} from '../db.js'
import {authenticate} from '../auth.js'
import {ApiError} from '../errors.js'
import {createRoomToken} from '../livekit.js'
export const callRouter=Router();callRouter.use(authenticate)
callRouter.post('/token',async(req,res,next)=>{try{const {roomId}=req.body||{};const {rows}=await pool.query(`SELECT r.id,u.name FROM discussion_rooms r JOIN users u ON u.id=$2 WHERE r.id=$1 AND (r.type='auto' AND r.year=u.year_of_study AND lower(r.course)=lower(u.course) OR EXISTS(SELECT 1 FROM room_members m WHERE m.room_id=r.id AND m.user_id=u.id))`,[roomId,req.auth.sub]);if(!rows[0])throw new ApiError(404,'room_not_found','Discussion room not found.');const token=await createRoomToken({roomName:rows[0].id,userId:req.auth.sub,userName:rows[0].name});res.json({token,url:process.env.LIVEKIT_URL})}catch(e){next(e)}})
callRouter.get('/active',async(req,res,next)=>{try{const {rows}=await pool.query(`SELECT c.*,r.name AS room_name,u.name AS started_by_name FROM room_calls c JOIN discussion_rooms r ON r.id=c.room_id JOIN users u ON u.id=c.started_by WHERE (r.type='auto' AND r.year=(SELECT year_of_study FROM users WHERE id=$1) AND lower(r.course)=lower((SELECT course FROM users WHERE id=$1))) OR EXISTS(SELECT 1 FROM room_members m WHERE m.room_id=c.room_id AND m.user_id=$1)`,[req.auth.sub]);res.json({calls:rows})}catch(e){next(e)}})
