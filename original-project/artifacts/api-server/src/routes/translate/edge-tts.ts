import { createWriteStream } from "fs";
import { pipeline } from "stream/promises";

export async function synthesizeEdgeTTS(
  text: string,
  voice: string,
  _speed: number,
  outputPath: string
): Promise<void> {
  const { MsEdgeTTS, OUTPUT_FORMAT } = await import("msedge-tts");

  const tts = new MsEdgeTTS();
  await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);

  const { audioStream } = tts.toStream(text);
  const writeStream = createWriteStream(outputPath);

  await pipeline(audioStream, writeStream);
}

export const EDGE_TTS_VOICES = [
  { id: "fr-FR-RemyMultilingualNeural", name: "🇫🇷 Remy - متعدد اللغات", lang: "fr-FR" },
  { id: "ar-SA-HamedNeural", name: "🇸🇦 حامد - السعودية", lang: "ar-SA" },
  { id: "ar-SA-ZariyahNeural", name: "🇸🇦 ذرية - السعودية", lang: "ar-SA" },
  { id: "ar-EG-ShakirNeural", name: "🇪🇬 شاكر - مصر", lang: "ar-EG" },
  { id: "ar-EG-SalmaNeural", name: "🇪🇬 سلمى - مصر", lang: "ar-EG" },
  { id: "ar-IQ-BasselNeural", name: "🇮🇶 باسل - العراق", lang: "ar-IQ" },
  { id: "ar-IQ-RanaNeural", name: "🇮🇶 رنا - العراق", lang: "ar-IQ" },
  { id: "ar-KW-FahedNeural", name: "🇰🇼 فهد - الكويت", lang: "ar-KW" },
  { id: "ar-KW-NouraNeural", name: "🇰🇼 نورا - الكويت", lang: "ar-KW" },
  { id: "en-US-JennyMultilingualNeural", name: "🌍 Jenny - متعدد اللغات", lang: "en-US" },
  { id: "en-US-RyanMultilingualNeural", name: "🌍 Ryan - متعدد اللغات", lang: "en-US" },
];
