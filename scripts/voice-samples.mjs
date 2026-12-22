// Generates one MP3 per Azure voice so the owner can pick the host's voice.
// Usage: node scripts/voice-samples.mjs   (needs SPEECH_KEY and SPEECH_REGION in .env.speech)
// Output: data/voice-samples/ (ignored by git)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const outDir = new URL('data/voice-samples/', root);
const LOCALES = ['ru-RU', 'az-AZ'];
const REQUEST_GAP_MS = 3200; // the free tier allows 20 requests per minute

try {
  process.loadEnvFile(fileURLToPath(new URL('.env.speech', root)));
} catch {
  // Variables may come from the environment instead.
}
const key = process.env.SPEECH_KEY?.trim();
const region = process.env.SPEECH_REGION?.trim().toLowerCase().replaceAll(' ', '');
if (!key || !/^[a-z0-9]+$/.test(region ?? '')) {
  console.error('Set SPEECH_KEY and SPEECH_REGION in .env.speech');
  process.exit(1);
}

const base = `https://${region}.tts.speech.microsoft.com/cognitiveservices`;

async function call(path, init = {}) {
  const res = await fetch(base + path, {
    ...init,
    headers: { 'Ocp-Apim-Subscription-Key': key, 'User-Agent': 'voice-samples', ...init.headers },
  });
  if (!res.ok) throw new Error(`Azure answered ${res.status} ${res.statusText} for ${path}`);
  return res;
}

const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const escapeXml = (s) => s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);

const INTRO = { 'ru-RU': 'Раунд первый. Викторина!', 'az-AZ': 'Birinci raund. Viktorina!' };
const PROMPT = { 'ru-RU': 'А теперь придумайте самый смешной ответ.', 'az-AZ': 'İndi isə ən gülməli cavabı fikirləşin.' };
const OUTRO = { 'ru-RU': 'Время вышло! И у нас есть победитель!', 'az-AZ': 'Vaxt bitdi! Qalibimiz məlumdur!' };

async function phrases(locale) {
  const lang = locale.slice(0, 2);
  const [quiz] = await readJson(`server/content/quiz.${lang}.json`);
  const [funny] = await readJson(`server/content/funny.${lang}.json`);
  return [INTRO[locale], quiz.question, ...quiz.options.map((o) => `${o}.`), PROMPT[locale], `${funny.text}.`, OUTRO[locale]];
}

const ssml = (locale, voice, lines) =>
  `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${locale}"><voice name="${voice}">` +
  lines.map(escapeXml).join('<break time="600ms"/>') +
  '</voice></speak>';

const voices = await (await call('/voices/list')).json();
await mkdir(outDir, { recursive: true });
let failed = 0;
for (const locale of LOCALES) {
  const lines = await phrases(locale);
  const own = voices.filter((v) => v.Locale === locale);
  const other = voices.filter((v) => v.Locale !== locale && v.SecondaryLocaleList?.includes(locale));
  console.log(`${locale}: ${own.length} native voices, ${other.length} multilingual voices`);
  // HD voices are billed separately, so only the standard ones are sampled.
  for (const v of own.filter((v) => /^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(v.ShortName))) {
    await new Promise((r) => setTimeout(r, REQUEST_GAP_MS));
    try {
      const res = await call('/v1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3' },
        body: ssml(locale, v.ShortName, lines),
      });
      const audio = Buffer.from(await res.arrayBuffer());
      await writeFile(new URL(`${v.ShortName}.mp3`, outDir), audio);
      console.log(`  ${v.ShortName} (${v.Gender}): ${Math.round(audio.length / 1024)} KB, ${lines.join('').length} characters`);
    } catch (e) {
      failed++;
      console.error(`  ${v.ShortName}: ${e.message}`);
    }
  }
}
if (failed) process.exitCode = 1;
