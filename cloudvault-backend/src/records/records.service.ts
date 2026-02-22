import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RecordEntity } from './entities/record.entity';
import { RecordFile, FileCategory } from './entities/record-file.entity';
import { CreateRecordDto } from './dto/create-record.dto';
import { FileAccessOtp } from './entities/file-access-otp.entity';
import { JwtService } from '@nestjs/jwt';
import { MailService } from '../auth/mail.service';
import * as bcrypt from 'bcrypt';
import { OtpPurpose } from './entities/file-access-otp.entity';
import { UnauthorizedException } from '@nestjs/common';

type Uploaded = Express.Multer.File;

@Injectable()
export class RecordsService {
  constructor(
    @InjectRepository(RecordEntity) private recordRepo: Repository<RecordEntity>,
    @InjectRepository(RecordFile) private fileRepo: Repository<RecordFile>,
    @InjectRepository(FileAccessOtp) private fileOtpRepo: Repository<FileAccessOtp>,
     private jwt: JwtService,
    private mail: MailService,
  ) {}

  async create(ownerUserId: string, dto: CreateRecordDto, filesByCategory: Partial<Record<FileCategory, Uploaded[]>>) {
    // 1) Create record
    const record = this.recordRepo.create({ ownerUserId, ...dto });

   try {
  await this.recordRepo.save(record);
} catch (err: any) {
  // Only duplicates are 23505 in Postgres
  if (err?.code === '23505') {
    throw new BadRequestException('Record name already exists');
  }
  throw new BadRequestException(err?.message || 'DB error');
}


    // 2) Store files (TEMP: store plaintext in ciphertext field for now)
    // After Python integration, we’ll replace this with encrypted bytes
    const rows: RecordFile[] = [];

    for (const [cat, files] of Object.entries(filesByCategory) as [FileCategory, Uploaded[]][]) {
      for (const f of files || []) {
        rows.push(
          this.fileRepo.create({
            ownerUserId,
            recordId: record.id,
            category: cat,
            originalName: f.originalname,
            mimeType: f.mimetype,
            sizeBytes: String(f.size),
            ciphertext: f.buffer, // TEMP
            cryptoMeta: { mode: 'TEMP_PLAINTEXT' }, // TEMP marker so you can see it
          }),
        );
      }
    }

    if (rows.length) await this.fileRepo.save(rows);

    return this.getOne(ownerUserId, record.id);
  }

  async list(ownerUserId: string) {
    return this.recordRepo.find({ where: { ownerUserId }, order: { createdAt: 'DESC' } });
  }

  async getOne(ownerUserId: string, recordId: string) {
    const record = await this.recordRepo.findOne({
      where: { id: recordId, ownerUserId },
      relations: ['files'],
    });
    if (!record) throw new BadRequestException('Record not found');
    return record;
  }


//newly
 private generateOtp(): string {
    return Math.floor(100000 + Math.random() * 900000).toString();
  }

  // ===== OTP REQUEST =====
  async requestActionOtp(ownerUserId: string, email: string, targetId: string, purpose: OtpPurpose) {
    if (!email) throw new BadRequestException('Email missing in JWT payload');

    const otp = this.generateOtp();
    const otpHash = await bcrypt.hash(otp, 10);

    // 2 minutes
    const expiresAt = new Date(Date.now() + 2 * 60 * 1000);

    await this.fileOtpRepo.save(
      this.fileOtpRepo.create({
        ownerUserId,
        targetId,
        purpose,
        otpHash,
        expiresAt,
        used: false,
      }),
    );

    await this.mail.sendOtp(email, otp); // reuse your mail service
    return { message: 'OTP sent (if email exists).' };
  }

  // ===== OTP VERIFY -> ACTION TOKEN =====
  async verifyActionOtp(ownerUserId: string, targetId: string, purpose: OtpPurpose, otp: string) {
    const record = await this.fileOtpRepo.findOne({
      where: { ownerUserId, targetId, purpose, used: false },
      order: { createdAt: 'DESC' },
    });

    if (!record) throw new BadRequestException('Invalid OTP');
    if (record.expiresAt.getTime() < Date.now()) throw new BadRequestException('OTP expired');

    const ok = await bcrypt.compare(otp, record.otpHash);
    if (!ok) throw new BadRequestException('Invalid OTP');

    record.used = true;
    await this.fileOtpRepo.save(record);

    // Short-lived action token (2 minutes)
    const actionToken = this.jwt.sign(
      {
        sub: ownerUserId,
        purpose,
        targetId,
        aud: 'file-access',
      },
      { expiresIn: '2m' },
    );

    return { actionToken, expiresInSeconds: 120 };
  }

  // ===== GUARD CHECK FOR ACTION TOKEN =====
  verifyActionToken(actionToken: string, ownerUserId: string, targetId: string, purpose: OtpPurpose) {
    try {
      const payload: any = this.jwt.verify(actionToken);

      if (payload?.aud !== 'file-access') throw new UnauthorizedException('Invalid action token');
      if (payload?.sub !== ownerUserId) throw new UnauthorizedException('Invalid action token');
      if (payload?.targetId !== targetId) throw new UnauthorizedException('Invalid action token');
      if (payload?.purpose !== purpose) throw new UnauthorizedException('Invalid action token');

      return true;
    } catch {
      throw new UnauthorizedException('Invalid or expired action token');
    }
  }

  // ===== FILE META (no ciphertext) =====
  async getFileMeta(ownerUserId: string, fileId: string) {
    const f = await this.fileRepo.findOne({ where: { id: fileId, ownerUserId } });
    if (!f) throw new BadRequestException('File not found');
    return {
      id: f.id,
      recordId: f.recordId,
      category: f.category,
      originalName: f.originalName,
      mimeType: f.mimeType,
      sizeBytes: f.sizeBytes,
      cryptoMeta: f.cryptoMeta ?? null,
      createdAt: f.createdAt,
    };
  }

  // ===== FILE DOWNLOAD (needs ciphertext select) =====
  async getFileForDownload(ownerUserId: string, fileId: string) {
  const f = await this.fileRepo
    .createQueryBuilder('rf')
    .select(['rf.id', 'rf.ownerUserId', 'rf.originalName', 'rf.mimeType', 'rf.sizeBytes'])
    .addSelect('rf.ciphertext') // because select:false
    .where('rf.id = :fileId', { fileId })
    .andWhere('rf.ownerUserId = :ownerUserId', { ownerUserId })
    .getOne();

  if (!f) throw new BadRequestException('File not found');

  console.log('DB file row:', {
    id: f.id,
    sizeBytes: f.sizeBytes,
    hasCiphertext: !!f.ciphertext,
    isBuffer: Buffer.isBuffer(f.ciphertext),
    cipherLen: f.ciphertext?.length,
  });

  return f;
}

}




