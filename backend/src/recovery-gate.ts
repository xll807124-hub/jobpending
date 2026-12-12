import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Database } from './database';

@Injectable()
export class RecoveryGate implements CanActivate {
  constructor(private readonly db:Database) {}

  async canActivate(context:ExecutionContext):Promise<boolean> {
    void context;
    if(process.env.RECOVERY_MODE!=='true')return true;
    try {
      const result=await this.db.query<{state:string;verified_at:Date|null}>("SELECT state,verified_at FROM recovery_read_gate WHERE singleton=true");
      if(result.rows[0]?.state==='open'&&result.rows[0].verified_at)return true;
    }catch{/* missing or unavailable recovery gate fails closed */}
    throw new ServiceUnavailableException({code:'RECOVERY_NOT_VERIFIED',message:'Recovery verification is pending'});
  }
}
