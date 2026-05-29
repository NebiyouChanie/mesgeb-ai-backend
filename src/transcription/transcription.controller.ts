import {
  BadRequestException,
  Controller,
  InternalServerErrorException,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AppConfigService } from '../config/config.service';
import { RequirePermission } from '../auth/require-permission.decorator';
import { Permission } from '../auth/permissions';

const SUPPORTED_LANGUAGES = ['en', 'am', 'ti', 'om'] as const;
type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

const LANGUAGE_LABELS: Record<SupportedLanguage, string> = {
  en: 'English',
  am: 'Amharic',
  ti: 'Tigrinya',
  om: 'Afan Oromo',
};

@RequirePermission(Permission.VIEW)
@Controller('transcribe')
export class TranscriptionController {
  constructor(private readonly config: AppConfigService) {}

  @Post()
  @UseInterceptors(FileInterceptor('audio', { limits: { fileSize: 20 * 1024 * 1024 } }))
  async transcribe(
    @UploadedFile() file: Express.Multer.File,
    @Query('language') language: string,
  ): Promise<{ text: string }> {
    if (!file) throw new BadRequestException('No audio file provided');

    const apiKey = this.config.googleApiKey;
    if (!apiKey) throw new InternalServerErrorException('GOOGLE_API_KEY not configured');

    const lang: SupportedLanguage = (SUPPORTED_LANGUAGES as readonly string[]).includes(language)
      ? (language as SupportedLanguage)
      : 'en';

    const audioBase64 = Buffer.from(file.buffer).toString('base64');
    const mimeType = file.mimetype || 'audio/webm';

    const body = {
      contents: [
        {
          parts: [
            {
              inline_data: {
                mime_type: mimeType,
                data: audioBase64,
              },
            },
            {
              text: `Transcribe this audio exactly as spoken in ${LANGUAGE_LABELS[lang]}. Output only the transcription text, no explanations or labels.`,
            },
          ],
        },
      ],
    };

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: { message: res.statusText } }));
      throw new InternalServerErrorException(
        err?.error?.message ?? 'Gemini transcription failed',
      );
    }

    const data = await res.json();
    const text: string = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    return { text: text.trim() };
  }
}
