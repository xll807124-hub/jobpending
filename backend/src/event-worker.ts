import { Database } from './database';
import { EventKeys, EventReplicator, IndependentEventStore } from './deletion-events';
import { IndependentLifeEventStore, LifeEventKeys, LifeEventReplicator } from './life-events';
import { IndependentMoodEventStore, MoodEventKeys, MoodEventReplicator } from './mood-events';

async function main():Promise<void>{
  const keys=new EventKeys();
  const lifeKeys=new LifeEventKeys();
  const db=new Database();
  const store=new IndependentEventStore();
  const lifeStore=new IndependentLifeEventStore();
  const replicator=new EventReplicator(db,store,keys);
  const lifeReplicator=new LifeEventReplicator(db,lifeStore,lifeKeys);
  const moodStore=new IndependentMoodEventStore();
  const moodReplicator=new MoodEventReplicator(db,moodStore,new MoodEventKeys());
  let running=true;
  process.once('SIGINT',()=>{running=false;});
  process.once('SIGTERM',()=>{running=false;});
  try{
    while(running){
      const result=await replicator.replicateOne();
      const life=await lifeReplicator.replicateOne();
      const mood=await moodReplicator.replicateOne();
      if(result.processed){process.stdout.write(JSON.stringify({event:'replication_attempt',delivered:result.delivered,error_code:result.error_code||null})+'\n');}
      if(life.processed){process.stdout.write(JSON.stringify({event:'life_replication_attempt',delivered:life.delivered,error_code:life.error_code||null})+'\n');}
      if(mood.processed){process.stdout.write(JSON.stringify({event:'mood_replication_attempt',delivered:mood.delivered})+'\n');}
      if(!result.processed&&!life.processed&&!mood.processed)await new Promise(resolve=>setTimeout(resolve,1000));
    }
  }finally{await store.close();await lifeStore.close();await moodStore.close();await db.onModuleDestroy();}
}
void main().catch(error=>{process.stderr.write(JSON.stringify({event:'worker_failed',code:error instanceof Error&&error.message.startsWith('EVENT_')?error.message:'WORKER_FAILED'})+'\n');process.exitCode=1;});
