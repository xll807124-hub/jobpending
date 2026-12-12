import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './module';
import { DataControlService } from './data-control';

async function main():Promise<void>{
  const app=await NestFactory.createApplicationContext(AppModule,{logger:false});
  try{const result=await app.get(DataControlService).purgeExpiredOne();process.stdout.write(`${JSON.stringify(result)}\n`);}finally{await app.close();}
}
void main().catch(error=>{process.stderr.write(`${error instanceof Error?error.message:'Purge failed'}\n`);process.exitCode=1;});
