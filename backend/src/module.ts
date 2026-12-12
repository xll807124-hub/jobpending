import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { HealthController } from './health.controller';
import { Database } from './database';
import { AvatarReviewCapability, AvatarReviewController, AvatarReviewService } from './avatar-review';
import { AvatarOss } from './avatar-oss';
import { WechatContentSafety } from './wechat-content-safety';
import { AuthController, AuthService } from './auth';
import { CardController, CardService } from './cards';
import { ProgressController, ProgressService } from './progress';
import { ActionController, ActionService } from './actions';
import { ReadModelController, ReadModelService } from './read-model';
import { ExportController, ExportService } from './exports';
import { DataControlController, DataControlService } from './data-control';
import { RecoveryGate } from './recovery-gate';
import { RecoveryNoticeController, RecoveryNoticeService } from './recovery-notices';
import { LifeController, LifeService } from './life';
import { PreparationController, PreparationService } from './preparation';
import { LifeDataControlService } from './life-data-control';
import { LifeImportController, LifeImportService } from './life-import';
import { ReminderController, ReminderService } from './reminders';

@Module({ controllers: [HealthController, AuthController, AvatarReviewController, CardController, ProgressController, ActionController, ReadModelController, ExportController, DataControlController, RecoveryNoticeController, LifeController, PreparationController, LifeImportController, ReminderController], providers: [Database, AuthService, WechatContentSafety, AvatarOss, AvatarReviewService, AvatarReviewCapability, CardService, ProgressService, ActionService, ReadModelService, ExportService, DataControlService, RecoveryNoticeService, LifeService, PreparationService, LifeDataControlService, LifeImportService, ReminderService, {provide:APP_GUARD,useClass:RecoveryGate}] })
export class AppModule {}
