# ADR 0011: Secret Shield, keys and personal data the model never reads

Status: accepted (2026-12-14). Built in service 0.3.0 and plugin 0.4.0; see "Built" at the end.

## Context

People paste API keys, tokens and personal data into prompts. Files and command output also show them (`.env`, `printenv`, logs). Today that text goes to the model and into the transcript.

The 2.1.345 mod API documents a hook on every path into the model's context (`docs/capabilities.md` §5a):
- **`prompt.submit`** sees the prompt before it enters, and `next({ ...e, text })` sends a rewritten one. The types use masking as their own example.
- **`tool.call`** can rewrite a tool's arguments before it runs: `next({ ...e, command })`. It can also answer with its own `result` after `next`, which core maps for the model and records as the tool's result.
- **`prompt.mention`** can refuse an `@file` read: `{ deny }`.
- **`prompt.attachment`** and **`session.send`** can be masked the same way.
- **`$.session.redact(text)`** masks credentials by the engine's own log rules. It is best effort and finds credentials only, not personal data.

## Decision

**Detection** is local and makes no model call:
- **Credentials:** `$.session.redact`, plus TokenMind's own patterns: AWS, GitHub, Stripe, Slack, OpenAI and Anthropic keys, JWTs and PEM private keys.
- **Personal data:**
  - email and phone numbers;
  - Aadhaar (with its Verhoeff check), PAN and IFSC;
  - card numbers (with the Luhn check);
  - bank account numbers, only next to a bank word.
- **Custom patterns:** the person can add their own in the dashboard. Each kind can be turned off.

**Masking:**
- Each found value becomes a placeholder, `⟦secret:<kind>#<n>⟧`, numbered per session. The same value always gets the same number.
- The model, the transcript and TokenMind's own stores see only the placeholder.

**The vault:**
- Real values are held by the daemon, encrypted with AES-256-GCM. The key is kept in the macOS Keychain (on other systems, the OS key store, or a file readable only by the person).
- Values are scoped per project and session, and are deleted when the session ends unless the person pins them.
- Hooks fetch a value only to put it back into a tool call.

**Putting values back:** the tool input is never rewritten. In the live spike, auto mode refused a Bash call whose input a hook had changed: its classifier gave no verdict. Instead:
- **The CLI reads the value at run time.** The TokenMind CLI fetches it from the vault while the command runs. The model writes, for example, `curl -H "Authorization: Bearer $(tokenmind secret get openai_key#1)" …`.
- **The value never appears in the command text.** Auto mode and the person review exactly what runs. If the command prints the value, output masking hides it.
- **`tokenmind secret get` is narrow.** It answers only for a value of the current project and session, only when its stdout is not a terminal, and logs each use.
- **Write and Edit keep the placeholder.** A file that needs the value gets it from a command the person can see, such as `tokenmind secret write .env KEY`.

**Output masking:**
- After every tool call, `tool.call` masks known values and new finds in the result before the model reads it.
- Known values are also matched in their base64, hex and URL-encoded forms.
- `@` mentions of `.env*`, `*.pem` and `id_*` files are refused, unless the person allows them.

**What the person sees:**
- A lock chip, `🔒 openai_key #1`, appears in place of the value.
- The panel lists what was hidden in the session. There the person can reveal a value on their own screen only, or mark it "not a secret" so it is sent as typed.

**Failure mode.** TokenMind's other hooks fail open. A failed mask here would leak the value, so the shield has its own setting:
- **`block`** (the default when the shield is on): if detection or the vault fails, the prompt is refused with a reason.
- **`allow`**: the prompt passes unmasked.

## What it does not promise

- **It is a guard, not a sandbox.** Text that matches no pattern, secrets inside images, or a value the model rebuilds from pieces can get through.
- **Text sent before the shield was on** stays where it already went.
- **Putting values back makes them reachable.** A command that uses a value can send it anywhere the command reaches. The shield hides values from the model, not from the commands the person allows.

## Open checks before building

These are run with the spike mod and recorded in capabilities §5a:
1. **The model reads the rewritten prompt:** passed 2026-12-14. Still open: whether the stored transcript row holds the raw value.
2. **A rewritten Bash `command` runs:** failed in auto mode, as Claude Code is designed. The design above therefore no longer rewrites input. The run-time read (`tokenmind secret get`) needs its own live check.
3. **The model reads a masked error:** passed 2026-12-14, through `{ deny }`. A masked success `result` is still to be checked.
4. **What `$.session.redact` covers:** it did not mask a fake value with no known key shape. Its coverage of real key shapes is still to be measured.
5. **A pasted `.env` (2026-12-14):** went to the model whole, because the spike knows only the fake pattern. Detection by key name (`*_SECRET`, `*_PASSWORD`, `*_KEY`, `*_TOKEN`), by passwords inside connection URLs and by high-entropy values is what the build must add first.

## Consequences

- Keys and personal data can be used in a session without the model or the transcript holding them.
- The daemon gains a small vault with its own key, a new security surface. It gets its own tests and threat notes before release.
- Each prompt and tool result gets a local scan of a few milliseconds. It costs no model tokens.

## Built (2026-12-14, service 0.3.0, plugin 0.4.0)

- **Detector:** `plugins/claude-code/hooks/shield.ts`.
  - Shapes for about 45 providers.
  - Name-based values in `.env`, YAML and JSON.
  - Checked PII, PFI and PHI rules.
  - The person's own patterns.
- **Hooks** in the plugin's mod:
  - `prompt.submit` and `prompt.attachment` rewrite text;
  - `tool.call` refuses a write or command that holds a placeholder, and masks results;
  - a result with an error, or a string result, comes back as a masked `{ deny }`.
- **What the spike taught, now in the rules:**
  - A value a rule found wrongly was replaced everywhere it appeared, even `id,` in code. Now a known value is replaced everywhere only at 6 characters or more, and only where no letter or digit borders it.
  - Code is left alone: a lower-case name counts only with a quoted value. A ternary (`a ? 'token' : 'x'`) and `PWD` are not values.
- **Vault:**
  - `shield_values` (migration 4) holds AES-256-GCM ciphertext bound to the project, and an HMAC fingerprint, so the same value gets the same number.
  - The key is in the macOS Keychain, through `security`. Elsewhere it is in `shield.key` (0600). `TOKENMIND_SHIELD_KEYSTORE` picks one.
- **Routes:** `POST /api/v1/shield/register | reveal | mask`, `GET` and `DELETE /api/v1/shield/values`.
- **CLI:** `tokenmind secret get | reveal | list | forget`.
  - `get` refuses a terminal.
  - `reveal` refuses a pipe.
- **Settings:** `shield.enabled` (default on), `categories`, `onError` (`block`), `customPatterns`. They are on the dashboard's Settings screen.
- **Not built:** a `secret write` command for files, and a dashboard list of hidden values with reveal.
- **Still to check live** (capabilities §5a):
  - a masked success result of a tool;
  - masking of an attached `@file`;
  - whether settings hooks (`UserPromptSubmit`) read the masked prompt;
  - the Keychain prompt on first use.

## Follow-up (2026-12-14, service 0.3.1, plugin 0.4.1)

A real paste got through: an SMTP password written as `Password - <value>`, between a `Username` line and a `Server IP` line. Rules alone cannot catch every format, and a model cannot be the guard: to judge a value it has to read it. So three local additions:

- **Pasted text** (prompts and attachments, not tool output, setting `shield.pastedRules`, on):
  - tokens with no label: 10 to 128 characters, mixed case and digits (or a symbol), Shannon entropy at least 3 bits a character, not hex, not a UUID, not words joined in code style;
  - credential blocks: a user line within 6 lines of a password, server or port line. The user name and password are hidden whatever they look like; a label alone on its line takes the next line.
- **Prose labels** everywhere: `Password - x`, `passcode: x`, `the API key is x`. The separator stays on one line, a dash needs spaces around it, and the value must look like a credential.
- **Project memory:** `GET /api/v1/shield/known` gives the plugin every stored value, synced at most every 10 s. A value hidden once is hidden in every later session. `tokenmind secret add [kind]` teaches a missed value, typed on the person's terminal with nothing shown.
  - There is no slash command for this. Its line may be recorded for the model.
- **The guard refuses only placeholders the session knows.** A placeholder written as an example (a test, a doc) is plain text.
- **Lessons from the live run.** The shield read this repository's own sources while it was built and stored false finds; each one masked a word everywhere:
  - `{ secret: 'secret' }` stored the word "secret". A value equal to its own name is now skipped.
  - "pass" followed by a line break and "- [Personal" was taken as a value.
  - So was "Pass --max-findings".
