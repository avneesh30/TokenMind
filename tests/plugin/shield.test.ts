import { describe, expect, it } from 'vitest';
import { detect, looksRandom, luhn, placeholder, placeholderGuard, ShieldTable, shieldDeep, shieldSettings, shieldText, verhoeff, type Find } from '../../plugins/claude-code/hooks/shield.ts';

// Every value here is made up for the test. Checksummed ones are built to pass their checksum.
function withVerhoeff(base: string): string {
  for (let c = 0; c <= 9; c++) if (verhoeff(base + c)) return base + c;
  throw new Error('no check digit');
}
const AADHAAR = withVerhoeff('23456789012');
const spaced = (d: string) => `${d.slice(0, 4)} ${d.slice(4, 8)} ${d.slice(8)}`;
const kinds = (text: string) => detect(text).map((f) => f.kind);
const values = (text: string) => detect(text).map((f) => f.value);

describe('Secret Shield detection', () => {
  it('finds credentials in a .env by name, in URLs, and leaves plain settings alone', () => {
    const env = [
      'POSTGRES_PORT=25432',
      'POSTGRES_PASSWORD=dev-only-postgres-password',
      'DATABASE_URL=postgres://app:url-pass-123@localhost:5432/app',
      'JWT_ACCESS_SECRET=dev-only-access-secret-change-me-0123456789',
      'ENCRYPTION_MASTER_KEY=ZGV2LW9ubHktaW5zZWN1cmUtbWFzdGVyLWtleS0zMmI=',
      'SEED_SUPER_ADMIN_PASSWORD=123456789',
      'API_KEY_HASH_SECRET=aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff00112233',
      'RATE_LIMIT_API_KEY_IP=300/60',
      'SMTP_FROM=App <no-reply@app.local>',
      'AWS_ACCESS_KEY_ID=',
      'SENTRY_DSN=',
      'PWD=/Users/me/project',
      'MAX_TOKENS=4000',
    ].join('\n');
    expect(values(env).sort()).toEqual(
      ['dev-only-postgres-password', 'url-pass-123', 'dev-only-access-secret-change-me-0123456789', 'ZGV2LW9ubHktaW5zZWN1cmUtbWFzdGVyLWtleS0zMmI=', '123456789', 'aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff00112233'].sort(),
    );
  });

  it('finds provider keys by their shape', () => {
    const text = [
      'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123',
      'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789ABCD',
      'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'AKIAIOSFODNN7EXAMPLE',
      'xoxb-1234567890-abcdefghij',
      'rzp_live_abcdefghijklmn',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop',
      'Authorization: Bearer abc.def.ghijklmnop1234',
      'curl --password=hunter2go https://x',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----',
    ].join('\n');
    expect(new Set(kinds(text))).toEqual(
      new Set(['anthropic_key', 'openai_key', 'github_token', 'aws_access_key', 'slack_token', 'razorpay_key', 'jwt', 'bearer_token', 'cli_password', 'private_key']),
    );
  });

  it('leaves code alone: references, type names, ternaries and options', () => {
    const code = [
      "const password = getPassword()",
      'token: string,',
      'claudeSessionId: id,',
      "via: ok ? 'token' : 'cookie',",
      "fetch(url, { credentials: 'include' })",
      'secret: process.env.API_SECRET,',
      'apiKey: config.apiKey,',
      "const url = `postgres://${user}:${pass}@host`",
      'version 1.2.3.4, git sha 3f2a9c1d4e5b6a7f8091a2b3c4d5e6f7a8b9c0d1, local ip 192.168.1.10, port 4000',
      'timestamp 1797248004940, id 1234567890123456',
      'git@github.com:owner/repo.git',
      'policy: strict, patient: true, account: settings',
      'max token: 4096, tokens: 200000, the token is expired, password - required',
      'if (password === confirmPassword) return',
      "const token = jwt.sign(payload, key)",
      'password: z.string().min(8),',
      'secret-scan passes, api key: ${API_KEY}',
      "{ kind: 'password', secret: 'secret' },",
      'the secret is caught.',
      'Pass --max-findings <n> to report up to n findings',
      'a fresh full test pass\n- [Personal git identity](notes.md)',
    ].join('\n');
    expect(detect(code)).toEqual([]);
  });

  it('finds credentials written as notes or prose, and names that end in secret_key', () => {
    const note = [
      'MINIO_ACCESS_KEY=fakeaccess123',
      'MINIO_SECRET_KEY=fakeaccess123-secret',
      'Username - noreply@corp.example',
      'Password - Fake9pass123',
      'login with user admin, passcode: 482913',
      'the API key is FAKEkeyAbc77 and access token - tok_fake_0042',
    ].join('\n');
    const found = detect(note).map((f) => [f.kind, f.value]);
    expect(found).toEqual(
      expect.arrayContaining([
        ['minio_access_key', 'fakeaccess123'],
        ['minio_secret_key', 'fakeaccess123-secret'],
        ['password', 'Fake9pass123'],
        ['password', '482913'],
        ['secret', 'FAKEkeyAbc77'],
        ['secret', 'tok_fake_0042'],
      ]),
    );
    expect(found).toHaveLength(6);
  });

  it('in pasted text, finds credential blocks and random-looking tokens with no label', () => {
    const paste = [
      'release1/imm-production',
      'abhi commit mat karna dev par',
      'Username - noreply@corp.example',
      'Password - qX7mvbrtplwz',
      '',
      'Server IP - 192.168.15.48',
      'Port - 25',
      '',
      'login',
      'admin.user',
      'password:',
      'Zz9fakeFAKEz',
      'build index-BJ1N2O1V.js sha 3f2a9c1d4e5b6a7f8091a2b3c4d5e6f7a8b9c0d1 uuid 79ed6474-6e1c-4672-822c-04e1dc9f02cd',
      'getUser2Name ParseConfigFile toolu_01ABCdefGHIjkl12345 v1.2.3-beta4 IC-330',
      'my wifi is nb83KdpQ0wLm, and the backup one Ab3$xyzkpq99',
    ].join('\n');
    const pasted = detect(paste, { pasted: true }).map((f) => [f.kind, f.value]);
    expect(pasted).toEqual(
      expect.arrayContaining([
        ['username', 'noreply@corp.example'],
        ['username', 'admin.user'],
        ['token', 'nb83KdpQ0wLm'],
        ['token', 'Ab3$xyzkpq99'],
      ]),
    );
    expect(pasted.map(([, v]) => v)).toEqual(expect.arrayContaining(['qX7mvbrtplwz', 'Zz9fakeFAKEz']));
    expect(pasted).toHaveLength(6);
    // Tool output (code) does not get these rules: only the labelled password line counts there.
    expect(detect(paste).map((f) => f.value).sort()).toEqual(['qX7mvbrtplwz']);
  });

  it('a token needs mixed characters spread out: ids, hashes and names in code are not tokens', () => {
    for (const w of ['3f2a9c1d4e5b6a7f8091', '79ed6474-6e1c-4672-822c-04e1dc9f02cd', 'getUser2Name', 'ParseConfigFile', 'index-BJ1N2O1V', 'toolu_01ABCdefGHIjkl12345', 'Version2Release', 'aaaaaaaaaA1', '1797248004940'])
      expect([w, looksRandom(w)]).toEqual([w, false]);
    for (const w of ['qX7mvbrtplwz', 'nb83KdpQ0wLm', 'Ab3$xyzkpq99', 'campus_Xk29vLq0pTz8'])
      expect([w, looksRandom(w)]).toEqual([w, true]);
  });

  it('still finds a quoted credential in code and JSON', () => {
    expect(values(`const client = new Client({ apiKey: 'live-key-1234567' })`)).toEqual(['live-key-1234567']);
    expect(values(`{"client_secret": "abc-def-1234"}`)).toEqual(['abc-def-1234']);
    expect(values(`password = "s3cret-value"`)).toEqual(['s3cret-value']);
  });

  it('finds Indian and global personal data, with checksums where they exist', () => {
    const text = `Aadhaar ${spaced(AADHAAR)}, PAN ABCPE1234F, phone +91 98765 43210 aur 9876543210, mail ravi.kumar@gmail.com,
Passport no: N1234567, Voter ID: ABC1234567, DOB: 12/04/1990, SSN 123-45-6789, NINO AB123456C, ip 49.36.12.7`;
    expect(new Set(kinds(text))).toEqual(new Set(['aadhaar', 'pan', 'phone', 'phone_in', 'email', 'passport', 'voter_id', 'date_of_birth', 'us_ssn', 'uk_nino', 'ip_address']));
    // A 12-digit number that fails the checksum, or has no grouping or label, is not an Aadhaar.
    const bad = AADHAAR.slice(0, 11) + ((Number(AADHAAR[11]) + 1) % 10);
    expect(kinds(`ref ${spaced(bad)}`)).not.toContain('aadhaar');
    expect(kinds(`order ${AADHAAR}`)).not.toContain('aadhaar');
    expect(kinds(`Aadhaar: ${AADHAAR}`)).toContain('aadhaar');
  });

  it('finds financial data: cards with Luhn, IBAN, UPI, IFSC, GSTIN, accounts', () => {
    const text = `Card 4111 1111 1111 1111 cvv: 123, expiry 09/29. IBAN GB82 WEST 1234 5698 7654 32. IFSC HDFC0001234.
A/c no: 123456789012. UPI ravi.k@okaxis. GSTIN 27ABCPE1234F1Z5. Wallet 0x52908400098527886E0F7030069857D2E4169EE7.`;
    expect(new Set(kinds(text))).toEqual(new Set(['card_number', 'card_cvv', 'card_expiry', 'iban', 'ifsc', 'bank_account', 'upi_id', 'gstin', 'crypto_wallet']));
    expect(luhn('4111111111111112')).toBe(false);
    expect(kinds('Card 4111 1111 1111 1112')).not.toContain('card_number');
  });

  it('finds health data: ABHA, record numbers, insurance, NHS, ICD-10', () => {
    const text = 'ABHA 91-1234-5678-9012, UHID: H-77821, Policy no: HLT/2026/88812, NHS 943 476 5919, Diagnosis: E11.9';
    expect(new Set(kinds(text))).toEqual(new Set(['abha_number', 'medical_record_number', 'health_insurance_id', 'nhs_number', 'icd10_code']));
  });

  it('turns categories off one by one and adds the person’s own patterns', () => {
    const text = 'PAN ABCPE1234F and EMP-00042 and API_TOKEN=abcd1234';
    expect(detect(text, { categories: { pii: false } }).map((f) => f.kind)).toEqual(['api_token']);
    expect(detect(text, { custom: [{ name: 'Employee id', pattern: 'EMP-\\d{5}' }] }).map((f) => f.kind)).toContain('employee_id');
    expect(detect(text, { custom: [{ name: 'broken', pattern: '(' }, { name: 'empty', pattern: 'x*' }] }).map((f) => f.kind).sort()).toEqual(['api_token', 'pan']);
  });
});

describe('Secret Shield masking', () => {
  it('gives each value one placeholder, also where it appears again, encoded or inside a URL', () => {
    const t = new ShieldTable();
    const first = shieldText(t, 'DB_PASSWORD=pa55-word-xyz\nDATABASE_URL=postgres://app:pa55-word-xyz@db/app', {});
    expect(first.text).toBe('DB_PASSWORD=⟦secret:db_password#s1⟧\nDATABASE_URL=postgres://app:⟦secret:db_password#s1⟧@db/app');
    expect(first.found).toHaveLength(1);
    const later = shieldText(t, `echo pa55-word-xyz | base64 -> ${btoa('pa55-word-xyz')}`, {});
    expect(later.text).toBe('echo ⟦secret:db_password#s1⟧ | base64 -> ⟦secret:db_password#s1⟧');
    expect(later.found).toEqual([]);
  });

  it('takes the service number for a value once it is stored, and never splits a longer word', () => {
    const t = new ShieldTable();
    t.add({ value: '123456789', kind: 'pin', category: 'secret' }, '7');
    expect(t.mask('pin 123456789, order 1234567890')).toBe('pin ⟦secret:pin#7⟧, order 1234567890');
  });

  it('takes the values the service stores, keeps session-only ones, and drops what the service forgot', () => {
    const t = new ShieldTable();
    t.add({ value: 'session-only-val9', kind: 'secret', category: 'secret' });
    expect(t.sync([{ n: 4, kind: 'smtp_password', category: 'secret', value: 'Old1stored-val' }, { n: 5, kind: 'token', category: 'secret', value: 'Kept2stored-val' }])).toBe(2);
    expect(t.mask('a Old1stored-val b Kept2stored-val c session-only-val9')).toBe(`a ${placeholder('smtp_password', '4')} b ${placeholder('token', '5')} c ${placeholder('secret', 's1')}`);
    expect(t.sync([{ n: 5, kind: 'token', category: 'secret', value: 'Kept2stored-val' }])).toBe(0);
    expect(t.mask('Old1stored-val Kept2stored-val')).toBe(`Old1stored-val ${placeholder('token', '5')}`);
  });

  it('masks every string in a tool result and keeps its shape', () => {
    const t = new ShieldTable();
    const found: Find[] = [];
    const [out, changed] = shieldDeep(t, { stdout: 'API_TOKEN=abcd1234efgh\n', stderr: '', interrupted: false, lines: ['ok', 'mail ravi.kumar@gmail.com'] }, {}, found);
    expect(changed).toBe(true);
    expect(out).toEqual({ stdout: 'API_TOKEN=⟦secret:api_token#s1⟧\n', stderr: '', interrupted: false, lines: ['ok', 'mail ⟦secret:email#s2⟧'] });
    expect(found.map((f) => f.category)).toEqual(['secret', 'pii']);
  });

  it('refuses a write or command that holds a placeholder, and lets reads through', () => {
    expect(placeholderGuard('Write', { file_path: '.env', content: 'KEY=⟦secret:key#3⟧' })).toContain('replace the real value');
    expect(placeholderGuard('Bash', { command: 'curl -H "x: ⟦secret:key#3⟧"' })).toContain('$(tokenmind secret get key#3)');
    expect(placeholderGuard('Bash', { command: 'echo ⟦secret:key#s1⟧' })).toContain('this session only');
    expect(placeholderGuard('Read', { file_path: '⟦secret:key#3⟧' })).toBeNull();
    expect(placeholderGuard('Bash', { command: 'ls' })).toBeNull();
    // With the session's table: only a placeholder of a value it hid is refused; an example is plain text.
    const t = new ShieldTable();
    t.add({ value: 'real-value-123', kind: 'key', category: 'secret' }, '3');
    const knows = (k: string, r: string) => t.knows(k, r);
    expect(placeholderGuard('Bash', { command: `echo ${placeholder('key', '3')}` }, knows)).toContain('key#3');
    expect(placeholderGuard('Write', { content: `expect(x).toBe('${placeholder('smtp_password', '4')}')` }, knows)).toBeNull();
  });

  it('fills settings the service did not send with safe defaults', () => {
    expect(shieldSettings(undefined)).toEqual({ enabled: true, categories: { secret: true, pii: true, pfi: true, phi: true }, onError: 'block', pastedRules: true, customPatterns: [] });
    expect(shieldSettings({ categories: { pii: false } as never }).categories).toEqual({ secret: true, pii: false, pfi: true, phi: true });
  });
});
