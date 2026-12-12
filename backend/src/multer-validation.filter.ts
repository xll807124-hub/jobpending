import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { MulterError } from 'multer';

@Catch(MulterError, PayloadTooLargeException)
export class MulterValidationFilter implements ExceptionFilter {
  catch(exception: MulterError | PayloadTooLargeException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse();
    let message = 'Invalid avatar upload';
    if (exception instanceof MulterError && exception.code === 'LIMIT_FILE_SIZE') {
      message = 'Avatar must be between 1 byte and 2MB';
    } else if (exception instanceof PayloadTooLargeException) {
      message = 'Avatar must be between 1 byte and 2MB';
    } else if (exception instanceof HttpException) {
      const body = exception.getResponse();
      if (typeof body === 'string') message = body;
    }
    response.status(422).json({ code: 'VALIDATION_FAILED', message });
  }
}
