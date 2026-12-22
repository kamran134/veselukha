# Localization: Russian and Azerbaijani

## Rules
- A room has one language, `ru` or `az` (`LANGS` in `shared/i18n.ts`). It decides the interface on the shared screen
  and on every phone, the questions, prompts and words, and the server's own messages.
- The host picks it with the RU / AZ switch in the lobby (event `host:setLang`, host only, lobby only). The choice is
  kept in the browser (`veselukha.lang`) and sent with `host:create`. A missing language means `ru`.
- Before joining, a phone uses `?lang=` from the QR code, then the stored choice, then the browser languages, then `ru`.
  The join page has its own switch. After joining, the room language wins.
- `/admin` stays in Russian; it edits the content of both languages.

## Code
- `client/src/i18n/ru.ts` is the reference dictionary and defines the type; `az.ts` must match it, so a missing string
  is a type error. Components read it with `useT()`, plain functions with `t()`. No interface text in components.
- `shared/i18n.ts`: languages, game titles and descriptions, theme names. `server/texts.ts`: messages of the content parser.
- `<html lang>` follows the language: `text-transform: uppercase` needs it to turn `i` into `İ`.
- `state.lang` may be missing while a client talks to a server of the previous version (deploys overlap): treat as `ru`.

## Content
- Built-in lists: `server/content/{quiz,funny,draw}.{ru,az}.json`. The Azerbaijani ones are written for local players,
  not translated.
- Edited lists are stored per language under a key: `quiz` is Russian (unchanged, so old data and the previous version
  keep working), `quiz.az` is Azerbaijani. Same for `funny` and `draw`. No database migration: `set_name` is free text and
  the previous version ignores keys it does not know.
- The host's own content of a room is kept when the language changes.

## Matching guesses (drawing game)
`normalizeGuess` is the same for both languages: NFC, lower case, `ё→е`, `ə→e`, `ı→i` (also `İ` and `I`), `ğ→g`, `ş→s`,
`ç→c`, `ö→o`, `ü→u`, and `w→s` (common chat spelling of `ş`). So "PİŞİK", "pişik", "pisik" and "piwik" are equal.
Player names are compared the same way for `İ/I/ı/i`. Quiz answers are picked, not typed, so they need no matching.

## Compatibility
Records and history are common to both languages. Rooms opened before the change stay Russian.
