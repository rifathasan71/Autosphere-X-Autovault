import {
  Body, Controller, Get, Param, Post, Req,Res, UseGuards, UseInterceptors, UploadedFiles,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '@nestjs/passport';
import { CreateRecordDto } from './dto/create-record.dto';
import { RecordsService } from './records.service';
import { Response } from 'express';

@Controller('records')
@UseGuards(AuthGuard('jwt'))
export class RecordsController {
  constructor(private records: RecordsService) {}

  @Post()
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'deedFiles', maxCount: 20 },
        { name: 'mutationFiles', maxCount: 20 },
        { name: 'taxFiles', maxCount: 20 },
        { name: 'mortgageFiles', maxCount: 20 },
        { name: 'nidFiles', maxCount: 20 },
        { name: 'evidenceFiles', maxCount: 50 },
      ],
      { limits: { fileSize: 15 * 1024 * 1024 } },
    ),
  )
  
 async create(
  @Body() dto: CreateRecordDto,
  @UploadedFiles()
  files: {
    deedFiles?: Express.Multer.File[];
    mutationFiles?: Express.Multer.File[];
    taxFiles?: Express.Multer.File[];
    mortgageFiles?: Express.Multer.File[];
    nidFiles?: Express.Multer.File[];
    evidenceFiles?: Express.Multer.File[];
  },
  @Req() req: any,
) {
   console.log('JWT USER PAYLOAD:', req.user);
  // ✅ correct user id extraction
  const ownerUserId = req.user?.id || req.user?.sub || req.user?.userId;
if (!ownerUserId) throw new Error('User ID missing from JWT');
  

  // ✅ SAFE fallback when no files are sent
 const safeFiles = files || {};


  return this.records.create(ownerUserId, dto, {
    DEED: safeFiles.deedFiles ?? [],
    MUTATION: safeFiles.mutationFiles ?? [],
    TAX: safeFiles.taxFiles ?? [],
    MORTGAGE: safeFiles.mortgageFiles ?? [],
    NID: safeFiles.nidFiles ?? [],
    EVIDENCE: safeFiles.evidenceFiles ?? [],
  });
}


  @Get()
  list(@Req() req: any) {
    const ownerUserId = req.user?.id || req.user?.sub;
    return this.records.list(ownerUserId);
  }

  @Get(':id')
  get(@Param('id') id: string, @Req() req: any) {
    const ownerUserId = req.user?.id || req.user?.sub;
    return this.records.getOne(ownerUserId, id);
  }


//newly
// Request OTP for file view/download
  @Post('files/:fileId/request-otp')
  requestFileOtp(
    @Param('fileId') fileId: string,
    @Body() body: { purpose: 'FILE_VIEW' | 'FILE_DOWNLOAD' },
    @Req() req: any,
  ) {
    const ownerUserId = req.user?.id || req.user?.sub || req.user?.userId;
    const email = req.user?.email;
    return this.records.requestActionOtp(ownerUserId, email, fileId, body.purpose);
  }

  // Verify OTP -> returns actionToken
  @Post('files/:fileId/verify-otp')
  verifyFileOtp(
    @Param('fileId') fileId: string,
    @Body() body: { purpose: 'FILE_VIEW' | 'FILE_DOWNLOAD'; otp: string },
    @Req() req: any,
  ) {
    const ownerUserId = req.user?.id || req.user?.sub || req.user?.userId;
    return this.records.verifyActionOtp(ownerUserId, fileId, body.purpose, body.otp);
  }

  // View = metadata endpoint (requires action token)
  @Get('files/:fileId/meta')
  async fileMeta(
    @Param('fileId') fileId: string,
    @Req() req: any,
  ) {
    const ownerUserId = req.user?.id || req.user?.sub || req.user?.userId;
    const token = String(req.headers['x-action-token'] || '');
    this.records.verifyActionToken(token, ownerUserId, fileId, 'FILE_VIEW');
    return this.records.getFileMeta(ownerUserId, fileId);
  }

  // Download endpoint (requires action token)
@Get('files/:fileId/download')
async downloadFile(
  @Param('fileId') fileId: string,
  @Req() req: any,
  @Res() res: Response,
) {
  const ownerUserId = req.user?.id || req.user?.sub || req.user?.userId;
  const token = String(req.headers['x-action-token'] || '');

  this.records.verifyActionToken(token, ownerUserId, fileId, 'FILE_DOWNLOAD');

  const f = await this.records.getFileForDownload(ownerUserId, fileId);

  // sanity logs (remove later)
  console.log('DOWNLOAD:', {
    name: f.originalName,
    isBuffer: Buffer.isBuffer(f.ciphertext),
    len: f.ciphertext?.length,
  });

  res.set({
    'Content-Type': f.mimeType || 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${(f.originalName || 'download.bin').replace(/"/g, '')}"`,
  });

  // ✅ THIS is the critical part
  return res.status(200).send(f.ciphertext);
}




  // Bank OTP is record-scoped: targetId = recordId
  @Post(':recordId/bank/request-otp')
  requestBankOtp(
    @Param('recordId') recordId: string,
    @Req() req: any,
  ) {
    const ownerUserId = req.user?.id || req.user?.sub || req.user?.userId;
    const email = req.user?.email;
    return this.records.requestActionOtp(ownerUserId, email, recordId, 'BANK_VIEW');
  }

  @Post(':recordId/bank/verify-otp')
  verifyBankOtp(
    @Param('recordId') recordId: string,
    @Body() body: { otp: string },
    @Req() req: any,
  ) {
    const ownerUserId = req.user?.id || req.user?.sub || req.user?.userId;
    return this.records.verifyActionOtp(ownerUserId, recordId, 'BANK_VIEW', body.otp);
  }
}

