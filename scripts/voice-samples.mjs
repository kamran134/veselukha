// Generates one MP3 per Azure voice and language so the owner can pick the host's voice.
// Usage: node scripts/voice-samples.mjs   (needs SPEECH_KEY and SPEECH_REGION in .env.speech)
// Output: data/voice-samples/ (ignored by git)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const outDir = new URL('data/voice-samples/', root);
const LOCALES = ['ru-RU', 'az-AZ'];
// Multilingual voices sampled in both languages: one host for the whole game.
const MULTILINGUAL = ['Andrew', 'Brian', 'Ava', 'Emma'].map((n) => `en-US-${n}MultilingualNeural`);
const MAX_REQUESTS = 20; // the free tier allows 20 requests per minute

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
  `<lang xml:lang="${locale}">${lines.map(escapeXml).join('<break time="600ms"/>')}</lang></voice></speak>`;

const voices = await (await call('/voices/list')).json();
await mkdir(outDir, { recursive: true });

const jobs = [];
for (const locale of LOCALES) {
  const lines = await phrases(locale);
  // HD voices are billed separately, so only the standard ones are sampled.
  const own = voices.filter((v) => v.Locale === locale && /^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(v.ShortName));
  const multi = voices.filter((v) => MULTILINGUAL.includes(v.ShortName) && v.SecondaryLocaleList?.includes(locale));
  for (const v of [...own, ...multi]) jobs.push({ locale, lines, voice: v.ShortName });
}
if (jobs.length > MAX_REQUESTS) throw new Error(`${jobs.length} samples exceed the free limit of ${MAX_REQUESTS} per minute`);

const results = await Promise.allSettled(
  jobs.map(async ({ locale, lines, voice }) => {
    const res = await call('/v1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3' },
      body: ssml(locale, voice, lines),
    });
    const audio = Buffer.from(await res.arrayBuffer());
    const file = `${locale.slice(0, 2)}-${voice.replace(/^.{6}|(Multilingual)?Neural$/g, '')}.mp3`;
    await writeFile(new URL(file, outDir), audio);
    return `${file}: ${Math.round(audio.length / 1024)} KB, ${lines.join('').length} characters`;
  }),
);
results.forEach((r, i) => console.log(r.status === 'fulfilled' ? r.value : `${jobs[i].voice}: ${r.reason.message}`));
if (results.some((r) => r.status === 'rejected')) process.exitCode = 1;
