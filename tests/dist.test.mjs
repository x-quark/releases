import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  DistError,
  SUMS_FILE,
  assertApp,
  auditApp,
  catalogProblems,
  channelNotes,
  channelTitle,
  compareVersions,
  downloadUrl,
  ghArgs,
  groupByApp,
  manifestProblems,
  parseArgs,
  parseSums,
  parseTag,
  planPublication,
  preparePublication,
  sumsProblems,
  sumsText,
} from '../scripts/dist.mjs';

const repo = 'x-quark/releases';
const digest = (text) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dist-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, text) => {
    const path = join(dir, name);
    writeFileSync(path, text);
    return path;
  };
  return { dir, write };
}

function manifest(version, file = `Demo_${version}_x64-setup.exe`, extra = {}) {
  return JSON.stringify({
    version,
    notes: 'Notes',
    pub_date: '2026-11-07T00:00:00Z',
    platforms: { 'windows-x86_64': { signature: 'c2lnbmF0dXJl', url: downloadUrl(repo, `demo-v${version}`, file) } },
    ...extra,
  });
}

/** A valid publication of the fictitious `demo` application, from real temporary files. */
function demo(t, { version = '1.2.0', manifestText, stableName = 'Demo-setup.exe', sums } = {}) {
  const { dir, write } = workspace(t);
  const installer = write(`Demo_${version}_x64-setup.exe`, `installer ${version}`);
  const signature = write(`Demo_${version}_x64-setup.exe.sig`, `signature ${version}`);
  const latest = write('latest.json', manifestText ?? manifest(version));
  const notes = write('notes.md', `Notes ${version}\r\n`);
  const assets = [installer, signature];
  if (sums !== undefined) assets.push(write(SUMS_FILE, sums));
  return preparePublication(
    {
      app: 'demo',
      name: 'Demo',
      version,
      notes,
      assets,
      stable: [`${installer}=${stableName}`],
      manifests: [latest],
    },
    dir,
  );
}

const online = (tag, files, extra = {}) => ({
  tag,
  title: '',
  body: '',
  draft: false,
  prerelease: false,
  assets: files.map(({ name, size, digest: fileDigest }) => ({ name, size, digest: fileDigest })),
  ...extra,
});

/** The releases as they stand once `pub` is fully published. */
const published = (pub) => [
  online(pub.tag, pub.versionFiles, { title: `${pub.name} ${pub.version}`, body: pub.notes }),
  online(pub.app, [...pub.stable, ...pub.manifests], { title: channelTitle(pub), body: channelNotes(pub) }),
];

test('tags: versions, channels and the rest', () => {
  assert.deepEqual(parseTag('rplace-v1.0.1'), { kind: 'version', app: 'rplace', version: '1.0.1' });
  assert.deepEqual(parseTag('x-tools-v2.10.0'), { kind: 'version', app: 'x-tools', version: '2.10.0' });
  assert.deepEqual(parseTag('x-tools'), { kind: 'channel', app: 'x-tools' });
  assert.equal(parseTag('v1.0.0').kind, 'other');
  assert.equal(parseTag('rplace-v1.0.1-beta.1').kind, 'other');
  assert.equal(parseTag('demo-v2').kind, 'other');
});

test('versions compare numerically', () => {
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
  assert.ok(compareVersions('0.9.0', '1.0.0') < 0);
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0);
});

test('application identifiers are lowercase slugs', () => {
  assertApp('x-tools');
  for (const app of ['Rplace', 'r_place', '', 'demo-v2', '-demo', undefined]) {
    assert.throws(() => assertApp(app), DistError, String(app));
  }
});

test('a publication gets a generated SHA256SUMS.txt covering every version file', (t) => {
  const pub = demo(t);
  assert.equal(pub.tag, 'demo-v1.2.0');
  assert.equal(pub.notes, 'Notes 1.2.0');
  assert.deepEqual(
    pub.versionFiles.map((file) => file.name),
    ['Demo_1.2.0_x64-setup.exe', 'Demo_1.2.0_x64-setup.exe.sig', 'latest.json', SUMS_FILE],
  );
  assert.deepEqual(pub.stable.map((file) => file.name), ['Demo-setup.exe']);
  assert.equal(pub.stable[0].digest, digest('installer 1.2.0'));
  const sums = parseSums(sumsText(pub.versionFiles));
  assert.equal(sums.size, 3);
  assert.equal(sums.get('Demo_1.2.0_x64-setup.exe'), digest('installer 1.2.0').slice(7));
});

test('a provided SHA256SUMS.txt must cover every other file', (t) => {
  assert.throws(() => demo(t, { sums: `${'0'.repeat(64)}  latest.json\n` }), /SHA256SUMS\.txt fourni incomplet/);
});

test('fixed names never contain the version', (t) => {
  assert.throws(() => demo(t, { stableName: 'Demo-1.2.0-setup.exe' }), /contient la version/);
});

test('manifests must announce the version and point to the version release', (t) => {
  const elsewhere = manifest('1.2.0', 'x', {
    platforms: { 'windows-x86_64': { signature: 's', url: 'https://api.github.com/repos/x-quark/demo/releases/assets/1' } },
  });
  assert.throws(() => demo(t, { manifestText: elsewhere }), /adresse hors de demo-v1\.2\.0/);
  assert.throws(() => demo(t, { manifestText: manifest('1.1.0') }), /annonce la version 1\.1\.0/);
  assert.throws(() => demo(t, { manifestText: `﻿${manifest('1.2.0')}` }), /BOM/);
});

test('manifest problems: unknown file, missing signature, Android variant', () => {
  const context = { repo, app: 'demo', version: '1.2.0', assetNames: new Set(['Demo.apk']) };
  const android = JSON.stringify({
    version: '1.2.0',
    platforms: { android: { url: downloadUrl(repo, 'demo-v1.2.0', 'Demo.apk'), signature: 's', versionCode: 1002000 } },
  });
  assert.deepEqual(manifestProblems('latest.json', android, context), []);
  const unknown = android.replace('Demo.apk', 'Other.apk');
  assert.match(manifestProblems('latest.json', unknown, context)[0], /ne correspond à aucun fichier/);
  const unsigned = android.replace('"signature":"s"', '"signature":""');
  assert.match(manifestProblems('latest.json', unsigned, context)[0], /signature manquante pour android/);
  assert.match(manifestProblems('latest.yml', 'x', context)[0], /JSON/);
});

test('plan: a first publication creates the version, then the channel, manifests last', (t) => {
  const pub = demo(t);
  const plan = planPublication(pub, []);
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(
    plan.steps.map((step) => [step.kind, step.files?.map((file) => file.name)]),
    [
      ['create-version', ['Demo_1.2.0_x64-setup.exe', 'Demo_1.2.0_x64-setup.exe.sig', 'latest.json', SUMS_FILE]],
      ['create-channel', undefined],
      ['upload-channel', ['Demo-setup.exe']],
      ['upload-channel', ['latest.json']],
    ],
  );
});

test('plan: nothing to do once everything is online', (t) => {
  const pub = demo(t);
  assert.deepEqual(planPublication(pub, published(pub)), { steps: [], problems: [], warnings: [] });
});

test('plan: a published version never changes', (t) => {
  const pub = demo(t);
  const releases = published(pub);
  releases[0].assets[0] = { ...releases[0].assets[0], digest: digest('another build') };
  assert.match(planPublication(pub, releases).problems[0], /déjà en ligne avec un autre contenu/);
});

test('plan: the channel never goes back to an older version', (t) => {
  const pub = demo(t);
  const plan = planPublication(pub, [...published(pub), online('demo-v1.10.0', [])]);
  assert.match(plan.problems[0], /1\.10\.0 est déjà publiée/);
});

test('plan: an interrupted publication resumes where it stopped', (t) => {
  const pub = demo(t);
  const draft = online(pub.tag, pub.versionFiles.slice(0, 1), { draft: true });
  assert.deepEqual(
    planPublication(pub, [draft]).steps.map((step) => step.kind),
    ['upload-version', 'publish-version', 'create-channel', 'upload-channel', 'upload-channel'],
  );
});

test('plan: a new version replaces the channel files, then its title and notes', (t) => {
  const previous = demo(t, { version: '1.1.0' });
  const pub = demo(t);
  const plan = planPublication(pub, published(previous));
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(
    plan.steps.map((step) => [step.kind, step.files?.map((file) => file.name)]),
    [
      ['create-version', ['Demo_1.2.0_x64-setup.exe', 'Demo_1.2.0_x64-setup.exe.sig', 'latest.json', SUMS_FILE]],
      ['upload-channel', ['Demo-setup.exe']],
      ['upload-channel', ['latest.json']],
      ['edit-channel', undefined],
    ],
  );
});

test('plan: channel files outside the publication are kept, with a warning', (t) => {
  const pub = demo(t);
  const releases = published(pub);
  releases[1].assets.push({ name: 'Old-name.exe', size: 1, digest: digest('old') });
  const plan = planPublication(pub, releases);
  assert.deepEqual(plan.steps, []);
  assert.match(plan.warnings[0], /Old-name\.exe/);
});

test('gh arguments keep releases out of Latest and replace channel files', (t) => {
  const pub = demo(t);
  const paths = { notes: 'notes.md', channelNotes: 'channel.md', file: (file) => file.name };
  const [create, , upload] = planPublication(pub, []).steps;
  const createArgs = ghArgs(create, pub, paths);
  assert.deepEqual(createArgs.slice(0, 3), ['release', 'create', 'demo-v1.2.0']);
  assert.ok(createArgs.includes('--latest=false'));
  assert.deepEqual(ghArgs(upload, pub, paths), [
    'release', 'upload', 'demo', 'Demo-setup.exe', '--repo', 'github.com/' + repo, '--clobber',
  ]);
});

test('every release mutation explicitly selects GitHub.com and preserves the repository override', (t) => {
  const pub = { ...demo(t), repo: 'other/app' };
  const paths = { notes: 'notes.md', channelNotes: 'channel.md', file: (file) => file.name };
  for (const step of [
    { kind: 'create-version', files: pub.versionFiles },
    { kind: 'upload-version', files: pub.versionFiles },
    { kind: 'publish-version' },
    { kind: 'create-channel', title: 'Demo' },
    { kind: 'upload-channel', files: pub.stable },
    { kind: 'edit-channel', title: 'Demo' },
  ]) {
    const args = ghArgs(step, pub, paths);
    assert.equal(args[args.indexOf('--repo') + 1], 'github.com/other/app', step.kind);
  }
});

test('channel notes link the version, the history and the permanent downloads', (t) => {
  const pub = demo(t);
  const notes = channelNotes(pub);
  assert.match(notes, /releases\/tag\/demo-v1\.2\.0/);
  assert.match(notes, /releases\?q=demo/);
  assert.match(notes, /releases\/download\/demo\/Demo-setup\.exe/);
  assert.equal(channelTitle(pub), 'Demo 1.2.0 (dernière version)');
});

test('checksums: missing and wrong entries are reported', () => {
  const files = [
    { name: 'a.exe', digest: digest('a') },
    { name: 'b.sig', digest: digest('b') },
  ];
  const text = `${digest('a').slice(7)}  a.exe\n${'f'.repeat(64)} *extra.md\n`;
  assert.deepEqual(sumsProblems(text, files), [`b.sig absent de ${SUMS_FILE}`]);
  assert.deepEqual(sumsProblems(text.replace(digest('a').slice(7), '0'.repeat(64)), files.slice(0, 1)), [
    `empreinte de a.exe fausse dans ${SUMS_FILE}`,
  ]);
});

test('catalog: listed channels, missing ones and orphans', () => {
  const readme = (apps) => ({
    name: 'README.md',
    text: apps.map((app) => `[x](${downloadUrl(repo, app, 'X-setup.exe')}) [h](${downloadUrl(repo, `${app}-v1.0.0`, 'x')})`).join('\n'),
  });
  assert.deepEqual(catalogProblems(repo, ['rplace'], [readme(['rplace'])]), []);
  assert.deepEqual(catalogProblems(repo, ['rplace', 'cosmos'], [readme(['rplace'])]), ['README.md : cosmos absent du catalogue']);
  assert.deepEqual(catalogProblems(repo, [], [readme(['gone'])]), ['README.md : lien vers un canal inexistant (gone)']);
  assert.deepEqual(catalogProblems(repo, [], [readme(['gone'])], { orphans: false }), []);
});

test('audit: a healthy channel, then a stale one', async (t) => {
  const pub = demo(t);
  const releases = groupByApp(published(pub)).get('demo');
  const texts = new Map([
    [downloadUrl(repo, pub.tag, SUMS_FILE), sumsText(pub.versionFiles)],
    [downloadUrl(repo, 'demo', 'latest.json'), pub.manifests[0].text],
  ]);
  const sizes = new Map([
    ...pub.versionFiles.map((file) => [downloadUrl(repo, pub.tag, file.name), file.size]),
    ...[...pub.stable, ...pub.manifests].map((file) => [downloadUrl(repo, 'demo', file.name), file.size]),
  ]);
  const io = { text: async (url) => texts.get(url), size: async (url) => sizes.get(url) ?? null };
  assert.deepEqual(await auditApp(repo, 'demo', releases, io), []);

  releases.channel.assets[0] = { ...releases.channel.assets[0], digest: digest('older installer') };
  const problems = await auditApp(repo, 'demo', releases, io);
  assert.match(problems[0], /Demo-setup\.exe n’est identique à aucun fichier de demo-v1\.2\.0/);
});

test('command line options', () => {
  const options = parseArgs(['publish', '--app', 'demo', '--asset', 'a', '--asset', 'b', '--dry-run']);
  assert.equal(options.command, 'publish');
  assert.deepEqual(options.assets, ['a', 'b']);
  assert.equal(options.dryRun, true);
  assert.throws(() => parseArgs(['publish', '--app']), /valeur manquante/);
  assert.throws(() => parseArgs(['publish', '--nope', 'x']), /option inconnue/);
  const seal = '0'.repeat(64);
  assert.equal(parseArgs(['publish-version', '--expected-plan-sha256', seal]).expectedPlanSha256, seal);
  assert.throws(() => parseArgs(['publish', '--expected-plan-sha256', seal]), /réservé à publish-version/);
  assert.throws(() => parseArgs(['check', '--expected-plan-sha256', seal]), /réservé à publish-version/);
  assert.throws(() => parseArgs(['publish-version', '--expected-plan-sha256', seal, '--expected-plan-sha256', seal]), /deux fois/);
});

test('publish-version plans only the version release and leaves an existing channel unchanged', (t) => {
  const { dir, write } = workspace(t);
  const old = demo(t);
  const pub = preparePublication({
    command: 'publish-version',
    app: 'demo',
    name: 'Demo',
    version: '2.0.0',
    notes: write('notes.md', 'Version notes'),
    assets: [write('Demo_2.0.0.exe', 'installer'), write('Demo_2.0.0.exe.sig', 'signature')],
  }, dir);
  const releases = published(old);
  const planned = planPublication(pub, releases);
  assert.deepEqual(planned.problems, []);
  assert.deepEqual(planned.steps.map(({ kind }) => kind), ['create-version']);
  assert.deepEqual(pub.versionFiles.map(({ name }) => name), ['Demo_2.0.0.exe', 'Demo_2.0.0.exe.sig', SUMS_FILE]);
  const args = ghArgs(planned.steps[0], pub, { notes: 'notes.md', file: ({ name }) => name });
  assert.deepEqual(args.slice(0, 3), ['release', 'create', 'demo-v2.0.0']);
  assert.equal(args.includes('--latest=false'), true);
  assert.equal(args.includes('--clobber'), false);
});

test('publish-version rejects channel options and requires a versioned payload', (t) => {
  const { dir, write } = workspace(t);
  const options = {
    command: 'publish-version',
    app: 'demo',
    name: 'Demo',
    version: '2.0.0',
    notes: write('notes.md', 'Version notes'),
    assets: [write('Demo_2.0.0.exe', 'installer')],
  };
  assert.throws(() => preparePublication({ ...options, stable: ['unused'] }, dir), /refuse --stable et --manifest/);
  assert.throws(() => preparePublication({ ...options, manifests: ['unused'] }, dir), /refuse --stable et --manifest/);
  assert.throws(() => preparePublication({ ...options, repo: 'demo/private' }, dir), /exige x-quark\/releases/);
  assert.throws(() => preparePublication({ ...options, assets: [write('Latest.JSON', '{}')] }, dir), /refuse latest\.json/);
  assert.throws(() => preparePublication({ ...options, assets: [write(SUMS_FILE, '')] }, dir), /au moins un fichier/);
});

const directInstaller = 'Demo_2.0.0.exe';
const directInstallerBytes = 'synthetic installer';
const directSum = digest(directInstallerBytes).slice(7);
const directSumLine = directSum + '  ' + directInstaller + '\n';

function directFixture(t) {
  const { dir, write } = workspace(t);
  const options = {
    command: 'publish-version',
    app: 'demo',
    name: 'Demo',
    version: '2.0.0',
    notes: write('notes.md', 'Version notes'),
    assets: [write(directInstaller, directInstallerBytes)],
  };
  return { dir, write, options };
}

const rejectedChecksumRows = [
  ['a malformed note', directSumLine + 'fixture-only note\n'],
  ['a malformed digest', directSumLine + 'abc  Demo_2.0.0_extra.exe\n'],
  ['an empty row', directSumLine + '\n'],
  ['leading whitespace', ' ' + directSumLine],
  ['trailing whitespace', directSumLine.replace('\n', ' \n')],
  ['a path with a slash', directSumLine + directSum + '  fixture/' + directInstaller + '\n'],
  ['a path with a backslash', directSumLine + directSum + '  fixture\\' + directInstaller + '\n'],
  ['an unknown basename', directSumLine + directSum + '  Demo_2.0.0_extra.exe\n'],
  ['the checksum file itself', directSumLine + directSum + '  ' + SUMS_FILE + '\n'],
  ['a duplicate with the same digest', directSumLine.repeat(2)],
  ['a conflicting duplicate before the valid row', '0'.repeat(64) + '  ' + directInstaller + '\n' + directSumLine],
];

test('publish-version rejects malformed and out-of-inventory checksum rows', async (t) => {
  for (const [description, text] of rejectedChecksumRows) {
    await t.test(description, (subtest) => {
      const { dir, write, options } = directFixture(subtest);
      options.assets.push(write(SUMS_FILE, text));
      assert.throws(() => preparePublication(options, dir), /SHA256SUMS\.txt/);
    });
  }
});

test('publish-version writes canonical sums without modifying the supplied file', (t) => {
  const { dir, write, options } = directFixture(t);
  const signature = directInstaller + '.sig';
  const signatureBytes = 'synthetic signature';
  const signatureSum = digest(signatureBytes).slice(7) + '  ' + signature;
  const sums = signatureSum + '\r\n' + directSum.toUpperCase() + ' *' + directInstaller + '\r\n';
  const supplied = write(SUMS_FILE, sums);
  options.assets.push(write(signature, signatureBytes), supplied);

  const pub = preparePublication(options, dir);
  const checksum = pub.versionFiles.find(({ name }) => name === SUMS_FILE);
  const canonical = directSumLine + signatureSum + '\n';
  assert.equal(checksum.digest, digest(canonical));
  assert.equal(readFileSync(checksum.path, 'utf8'), canonical);
  assert.equal(readFileSync(supplied, 'utf8'), sums);
  assert.deepEqual(pub.versionFiles.map(({ name }) => name), [directInstaller, signature, SUMS_FILE]);
});

test('publish-version rejects missing and incorrect checksum entries', (t) => {
  const { dir, write, options } = directFixture(t);
  const sumsPath = write(SUMS_FILE, '');
  options.assets.push(sumsPath);
  assert.throws(() => preparePublication(options, dir), /SHA256SUMS\.txt/);
  write(SUMS_FILE, '0'.repeat(64) + '  ' + directInstaller + '\n');
  assert.throws(() => preparePublication(options, dir), /empreinte.*fausse/);
});

test('publish retains its historical checksum parsing for a standing channel', (t) => {
  const version = '1.2.0';
  const installer = 'Demo_1.2.0_x64-setup.exe';
  const sums = [
    digest('installer ' + version).slice(7) + '  ' + installer,
    digest('signature ' + version).slice(7) + '  ' + installer + '.sig',
    digest(manifest(version)).slice(7) + '  latest.json',
    digest('fixture').slice(7) + '  extra.txt',
    'fixture-only note',
    '',
  ].join('\n');

  const pub = demo(t, { version, sums });
  assert.equal(pub.versionOnly, false);
  assert.equal(pub.versionFiles.find(({ name }) => name === SUMS_FILE).digest, digest(sums));
  assert.deepEqual(planPublication(pub, published(pub)).problems, []);
});

test('publish-version requires the exact version as a filename component', async (t) => {
  const mismatches = [
    'Demo-setup.exe',
    'Demo_2.1.0.exe',
    'Demo_12.0.0.exe',
    'Demo_2.0.01.exe',
    'Demo_1.2.0.0.exe',
    'Demo_2.0.0.4.exe',
    'Demo_2.0.0beta.exe',
  ];
  for (const name of mismatches) {
    await t.test(name, (subtest) => {
      const { dir, write, options } = directFixture(subtest);
      options.assets = [write(name, directInstallerBytes)];
      assert.throws(() => preparePublication(options, dir), /nom de fichier.*version 2\.0\.0/);
    });
  }
});

test('publish-version accepts exact version components in packages and signatures', (t) => {
  const { dir, write, options } = directFixture(t);
  const names = ['Demo-v2.0.0.tar.gz', 'Demo.2.0.0.7z', 'Demo_2.0.0_windows-x64.exe.sig'];
  options.assets = names.map((name) => write(name, directInstallerBytes));

  const pub = preparePublication(options, dir);
  const checksum = pub.versionFiles.find(({ name }) => name === SUMS_FILE);
  assert.equal(readFileSync(checksum.path, 'utf8'), names.slice().sort()
    .map((name) => directSum + '  ' + name + '\n').join(''));
});

function auditDirect(text, { name = directInstaller, expectedText = text } = {}) {
  const tag = 'demo-v2.0.0';
  const url = downloadUrl(repo, tag, SUMS_FILE);
  const read = async (target) => {
    assert.equal(target, url);
    return Buffer.from(text);
  };
  const entry = groupByApp([online(tag, [
    { name, size: Buffer.byteLength(directInstallerBytes), digest: digest(directInstallerBytes) },
    { name: SUMS_FILE, size: Buffer.byteLength(expectedText), digest: digest(expectedText) },
  ], { body: 'Version notes\n\n<!-- x-quark-dist: version-only -->' })]).get('demo');
  return auditApp(repo, 'demo', entry, {
    bytes: read,
    text: async (target) => (await read(target)).toString('utf8'),
  });
}

test('direct release audit rejects the same invalid checksum rows as preparation', async (t) => {
  for (const [description, text] of rejectedChecksumRows) {
    await t.test(description, async () => {
      const problems = await auditDirect(text);
      assert.match(problems.join('\n'), /demo-v2\.0\.0.*SHA256SUMS\.txt/);
    });
  }
});

test('direct release audit checks the tagged version in the published filenames', async () => {
  const name = 'Demo-setup.exe';
  const problems = await auditDirect(directSum + '  ' + name + '\n', { name });
  assert.match(problems.join('\n'), /nom de fichier.*version 2\.0\.0/);
});

test('direct release audit verifies the checksum download against the release inventory', async () => {
  const changedText = directSum.toUpperCase() + '  ' + directInstaller + '\n';
  assert.equal(changedText.length, directSumLine.length);
  assert.notEqual(changedText, directSumLine);
  assert.match((await auditDirect(changedText, { expectedText: directSumLine })).join('\n'),
    /contenu public différent de l’inventaire/);
  assert.deepEqual(await auditDirect(directSumLine), []);
});

test('direct release audit requires canonical published checksum bytes', async () => {
  const alternate = directSum.toUpperCase() + ' *' + directInstaller + '\r\n';
  assert.match((await auditDirect(alternate)).join('\n'), /SHA256SUMS\.txt.*non canonique/);
});

test('a later direct release remains audited without becoming the version of the standing channel', async (t) => {
  const old = demo(t);
  const { dir, write } = workspace(t);
  const direct = preparePublication({
    command: 'publish-version',
    app: 'demo',
    name: 'Demo',
    version: '2.0.0',
    notes: write('notes.md', 'Version notes'),
    assets: [write('Demo_2.0.0.exe', 'installer')],
  }, dir);
  const released = online(direct.tag, direct.versionFiles, {
    title: 'Demo 2.0.0',
    body: 'Version notes\n\n<!-- x-quark-dist: version-only -->',
  });
  const releases = [...published(old), released];
  assert.deepEqual(planPublication(old, releases, old.tag), { steps: [], problems: [], warnings: [] });
  assert.deepEqual(planPublication(direct, releases), { steps: [], problems: [], warnings: [] });
  const { channel, versions } = groupByApp(releases).get('demo');
  const sums = new Map([
    [downloadUrl(repo, old.tag, SUMS_FILE), sumsText(old.versionFiles)],
    [downloadUrl(repo, direct.tag, SUMS_FILE), sumsText(direct.versionFiles)],
    [downloadUrl(repo, old.app, 'latest.json'), old.manifests[0].text],
  ]);
  const sizes = new Map([
    ...old.stable.map((file) => [downloadUrl(repo, old.app, file.name), file.size]),
    ...old.versionFiles.map((file) => [downloadUrl(repo, old.tag, file.name), file.size]),
  ]);
  const reads = [];
  const io = {
    text: async (url) => { reads.push(url); return sums.get(url); },
    bytes: async (url) => { reads.push(url); return Buffer.from(sums.get(url)); },
    size: async (url) => sizes.get(url),
    digest: async (url) => old.stable.find((file) => downloadUrl(repo, old.app, file.name) === url)?.digest,
  };
  assert.deepEqual(await auditApp(repo, 'demo', { channel, versions }, io), []);
  assert.ok(reads.includes(downloadUrl(repo, direct.tag, SUMS_FILE)));
  assert.deepEqual(await auditApp(repo, 'demo', { channel: null, versions: [versions[0]] }, io), []);
});

function mixedChannel(t, { fixedOnly = false, channelOnDirect = true } = {}) {
  const old = demo(t);
  const direct = demo(t, { version: '2.0.0' });
  const archived = direct.versionFiles.filter((file) => !file.name.endsWith('.json') && file.name !== SUMS_FILE);
  const checksums = Buffer.from(sumsText(archived));
  const release = online(direct.tag, [...archived, {
    name: SUMS_FILE, size: checksums.length, digest: digest(checksums),
  }], { title: 'Demo 2.0.0', body: 'Notes\n\n<!-- x-quark-dist: version-only -->' });
  const channelSource = channelOnDirect ? direct : old;
  const assets = [...channelSource.stable, ...(fixedOnly ? [] : channelSource.manifests)];
  const channel = online('demo', assets, {
    title: channelTitle(channelSource),
    body: channelNotes({ ...channelSource, manifests: fixedOnly ? [] : channelSource.manifests }),
  });
  const oldRelease = published(old)[0];
  const files = new Map([
    ...old.versionFiles.map((file) => [downloadUrl(repo, old.tag, file.name), readFileSync(file.path)]),
    ...archived.map((file) => [downloadUrl(repo, direct.tag, file.name), readFileSync(file.path)]),
    [downloadUrl(repo, direct.tag, SUMS_FILE), checksums],
    ...assets.map((file) => [downloadUrl(repo, 'demo', file.name), readFileSync(file.path)]),
  ]);
  if (fixedOnly) {
    oldRelease.assets = oldRelease.assets.filter((asset) => asset.name !== 'latest.json' && asset.name !== SUMS_FILE);
    const oldChecksums = Buffer.from(sumsText(oldRelease.assets));
    oldRelease.assets.push({ name: SUMS_FILE, size: oldChecksums.length, digest: digest(oldChecksums) });
    files.delete(downloadUrl(repo, old.tag, 'latest.json'));
    files.set(downloadUrl(repo, old.tag, SUMS_FILE), oldChecksums);
  }
  const releases = [oldRelease, release, channel];
  const entry = () => groupByApp(releases).get('demo');
  const bytes = async (url) => {
    assert.ok(files.has(url), 'Unexpected public read: ' + url);
    return files.get(url);
  };
  const io = {
    bytes,
    text: async (url) => (await bytes(url)).toString('utf8'),
    size: async (url) => files.get(url)?.length ?? null,
    digest: async (url) => digest(await bytes(url)),
  };
  const replaceChannelFile = (name, buffer) => {
    const asset = { name, size: buffer.length, digest: digest(buffer) };
    const position = channel.assets.findIndex((file) => file.name === name);
    if (position === -1) channel.assets.push(asset);
    else channel.assets[position] = asset;
    files.set(downloadUrl(repo, 'demo', name), buffer);
  };
  return { channel, direct, old, release, releases, entry, files, io, replaceChannelFile };
}

test('mixed stable: a direct release can become the public reference without an immutable manifest', async (t) => {
  const state = mixedChannel(t);
  const latest = state.files.get(downloadUrl(repo, 'demo', 'latest.json'));
  state.replaceChannelFile('latest.json', Buffer.from(latest.toString().replace('c2lnbmF0dXJl', 'signature 2.0.0')));
  assert.equal(state.release.assets.some((asset) => asset.name === 'latest.json'), false);
  assert.deepEqual(await auditApp(repo, 'demo', state.entry(), state.io), []);
});

test('mixed stable: pending plans require evidence when a higher direct release may already be served', (t) => {
  const state = mixedChannel(t);
  const pub = demo(t, { version: '1.2.1' });
  const plan = planPublication(pub, state.releases);
  assert.deepEqual(plan.steps, []);
  assert.match(plan.problems.join('\n'), /version servie.*non vérifiée/);
});

test('mixed stable: a published signature must match a manifest written only to the channel', async (t) => {
  const state = mixedChannel(t);
  assert.match((await auditApp(repo, 'demo', state.entry(), state.io)).join('\n'), /signature.*\.sig/);
});

test('mixed stable: a stale public manifest body cannot override the release inventory', async (t) => {
  const state = mixedChannel(t, { channelOnDirect: false });
  state.files.set(downloadUrl(repo, 'demo', 'latest.json'), Buffer.from(state.direct.manifests[0].text));
  assert.match((await auditApp(repo, 'demo', state.entry(), state.io)).join('\n'), /latest\.json.*inventaire/);
});

test('mixed stable: a normal manifest and fixed downloads already moved to a direct release are inconsistent', async (t) => {
  const state = mixedChannel(t, { channelOnDirect: false });
  const asset = state.direct.stable[0];
  state.replaceChannelFile(asset.name, readFileSync(asset.path));
  assert.match((await auditApp(repo, 'demo', state.entry(), state.io)).join('\n'), /fichiers fixes.*demo-v1\.2\.0/);
});

test('mixed stable: missing latest.json does not silently become fixed-only when channel notes were edited', async (t) => {
  const state = mixedChannel(t, { channelOnDirect: false });
  state.channel.body = 'Operator channel notes';
  state.channel.assets = state.channel.assets.filter((asset) => asset.name !== 'latest.json');
  state.files.delete(downloadUrl(repo, 'demo', 'latest.json'));
  assert.match((await auditApp(repo, 'demo', state.entry(), state.io)).join('\n'), /manifeste absent.*latest\.json/);
});

test('fixed-only mixed: the published bytes identify the promoted release without a latest.json', async (t) => {
  const state = mixedChannel(t, { fixedOnly: true });
  state.channel.body = '';
  state.channel.title = channelTitle(state.old);
  assert.deepEqual(await auditApp(repo, 'demo', state.entry(), state.io), []);
});

test('fixed-only mixed: identical payloads from several releases do not prove one version', async (t) => {
  const state = mixedChannel(t, { fixedOnly: true });
  const channelAsset = state.channel.assets[0];
  const older = state.releases[0];
  const oldInstaller = older.assets.find(({ name }) => name.endsWith('.exe'));
  Object.assign(oldInstaller, { size: channelAsset.size, digest: channelAsset.digest });
  state.files.set(downloadUrl(repo, older.tag, SUMS_FILE), Buffer.from(sumsText(older.assets)));
  assert.match((await auditApp(repo, 'demo', state.entry(), state.io)).join('\n'), /version unique.*fichiers fixes/);
});

test('fixed-only mixed: a documented older permanent download is retained', async (t) => {
  const state = mixedChannel(t, { fixedOnly: true });
  state.replaceChannelFile('Demo-legacy.exe', readFileSync(state.old.stable[0].path));
  assert.deepEqual(await auditApp(repo, 'demo', state.entry(), state.io), []);
});

test('fixed-only mixed: a public download with different bytes at the same size is rejected', async (t) => {
  const state = mixedChannel(t, { fixedOnly: true });
  const fixed = state.channel.assets[0];
  assert.equal(fixed.size, Buffer.byteLength('installer 1.2.0'));
  state.files.set(downloadUrl(repo, 'demo', fixed.name), Buffer.from('installer 1.2.0'));
  assert.match((await auditApp(repo, 'demo', state.entry(), state.io)).join('\n'), /Demo-setup\.exe.*empreinte publique/);
});
