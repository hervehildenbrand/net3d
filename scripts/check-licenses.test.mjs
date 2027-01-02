import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  ALLOWED_LICENSES,
  classifyLicenseText,
  collectGoDependencies,
  collectJsDependencies,
  evaluateLicenseExpression,
  extractNoticeSummary,
  parsePnpmLockfile,
  renderNoticesMarkdown,
  runLicenseCheck,
} from './check-licenses.mjs'

const SCRIPT_PATH = fileURLToPath(new URL('./check-licenses.mjs', import.meta.url))

function makeTree(t, files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'check-licenses-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }
  return dir
}

const MIT_TEXT = `MIT License

Copyright (c) 2019 Tim van Scherpenzeel

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`

const ISC_TEXT = `Copyright (c) 2025 Example Author

Permission to use, copy, modify, and distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS.
`

const ZERO_BSD_TEXT = `Zero-Clause BSD

Copyright (c) 2025 Example Author

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE.
`

const BSD2_TEXT = `Copyright (c) 2024 Example Org. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
this list of conditions and the following disclaimer in the documentation
and/or other materials provided with the distribution.
`

const BSD3_TEXT = `Copyright (c) 2011, Open Knowledge Foundation Ltd.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

    Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.

    Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in
    the documentation and/or other materials provided with the
    distribution.

    Neither the name of the Open Knowledge Foundation Ltd. nor the
    names of its contributors may be used to endorse or promote
    products derived from this software without specific prior written
    permission.
`

const APACHE2_TEXT = `                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   APPENDIX: How to apply the Apache License to your work.

      Copyright [yyyy] [name of copyright owner]

      Licensed under the Apache License, Version 2.0 (the "License");
`

const YAML_DUAL_TEXT = `This project is covered by two different licenses: MIT and Apache.

Copyright (c) 2006-2010 Kirill Simonov
Copyright (c) 2006-2011 Kirill Simonov

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

### Apache License ###

Copyright (c) 2011-2019 Canonical Ltd

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
`

const BSD4_TEXT = `Copyright (c) 1995 Example University. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice.
2. Redistributions in binary form must reproduce the above copyright notice.
3. All advertising materials mentioning features or use of this software must
display the following acknowledgement: This product includes software developed
by Example University.
4. Neither the name of Example University nor the names of its contributors may
be used to endorse or promote products derived from this software without
specific prior written permission.
`

const JSON_LICENSE_TEXT = `Copyright (c) 2002 JSON.org

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

The Software shall be used for Good, not Evil.
`

const APACHE_MENTION_PROPRIETARY_TEXT = `Proprietary License

Copyright (c) 2025 Example Corp. All rights reserved.
This component is not open source. Certain upstream interfaces referenced here
are licensed under the Apache License, Version 2.0.
`

const HIPPOCRATIC_TEXT = `Hippocratic License Version 2.1

Copyright 2024 Example Author

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, subject to the following conditions:

The licensee shall not use the Software to violate human rights.
`

function makeMinimalLockfile({ pkgLicense = 'MIT', includeLicenseFile = false, omitLicense = false } = {}) {
  const pkgJson = {
    name: 'webgl-constants',
    version: '1.1.1',
    author: 'Tim van Scherpenzeel',
  }
  if (!omitLicense) {
    pkgJson.license = pkgLicense
  }

  const files = {
    'pnpm-lock.yaml': [
      "lockfileVersion: '9.0'",
      '',
      'importers:',
      '',
      '  .:',
      '    devDependencies:',
      '      vitest:',
      '        specifier: ^3.2.0',
      '        version: 3.2.6',
      '',
      '  packages/web:',
      '    dependencies:',
      "      '@net3d/shared':",
      '        specifier: workspace:*',
      '        version: link:../shared',
      '      webgl-constants:',
      '        specifier: 1.1.1',
      '        version: 1.1.1',
      "      '@scope/helper':",
      '        specifier: 1.0.0',
      '        version: 1.0.0(react@19.2.7)',
      '    devDependencies:',
      '      vite:',
      '        specifier: ^6.0.0',
      '        version: 6.4.3',
      '',
      'snapshots:',
      '',
      '  vitest@3.2.6: {}',
      '',
      '  vite@6.4.3:',
      '    dependencies:',
      '      caniuse-lite: 1.0.30001700',
      '',
      '  caniuse-lite@1.0.30001700: {}',
      '',
      '  webgl-constants@1.1.1: {}',
      '',
      "  '@scope/helper@1.0.0(react@19.2.7)': {}",
      '',
    ].join('\n'),
    'node_modules/.pnpm/webgl-constants@1.1.1/node_modules/webgl-constants/package.json':
      JSON.stringify(pkgJson, null, 2),
    'node_modules/.pnpm/@scope+helper@1.0.0_deadbeef/node_modules/@scope/helper/package.json':
      JSON.stringify({ name: '@scope/helper', version: '1.0.0', license: 'BSD-2-Clause' }, null, 2),
    'node_modules/.pnpm/@scope+helper@1.0.0_deadbeef/node_modules/@scope/helper/LICENSE': BSD2_TEXT,
    'node_modules/.pnpm/caniuse-lite@1.0.30001700/node_modules/caniuse-lite/package.json':
      JSON.stringify({ name: 'caniuse-lite', version: '1.0.30001700', license: 'CC-BY-4.0' }, null, 2),
  }

  if (includeLicenseFile) {
    files['node_modules/.pnpm/webgl-constants@1.1.1/node_modules/webgl-constants/LICENSE'] = MIT_TEXT
  }

  return files
}

test('evaluateLicenseExpression_allowlistedIds_allPass', () => {
  for (const lic of [
    'MIT',
    'ISC',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'Apache-2.0',
    '0BSD',
    'BlueOak-1.0.0',
    'CC0-1.0',
    'Unlicense',
    'Python-2.0',
  ]) {
    assert.equal(ALLOWED_LICENSES.has(lic), true, lic)
    assert.deepEqual(evaluateLicenseExpression(lic), { allowed: true })
  }
})

test('evaluateLicenseExpression_disallowedIds_rejectsHippocraticAndOthers', () => {
  for (const lic of ['Hippocratic-2.1', 'GPL-3.0-only', 'CC-BY-4.0', 'UNLICENSED', 'UNKNOWN', '']) {
    const res = evaluateLicenseExpression(lic)
    assert.equal(res.allowed, false, `expected ${lic} to be rejected`)
    assert.ok(res.reason)
  }
})

test('evaluateLicenseExpression_spdxOrAndPrecedence_evaluatedCorrectly', () => {
  assert.equal(evaluateLicenseExpression('(MIT OR Apache-2.0)').allowed, true)
  assert.equal(evaluateLicenseExpression('BSD-2-Clause OR MIT').allowed, true)
  assert.equal(evaluateLicenseExpression('Hippocratic-2.1 OR MIT').allowed, true)
  assert.equal(evaluateLicenseExpression('MIT AND Apache-2.0').allowed, true)
  assert.equal(evaluateLicenseExpression('GPL-3.0-only OR MIT AND Apache-2.0').allowed, true)

  assert.equal(evaluateLicenseExpression('MIT AND GPL-3.0-only').allowed, false)
  assert.equal(evaluateLicenseExpression('MIT AND Hippocratic-2.1').allowed, false)
  assert.equal(evaluateLicenseExpression('MIT AND UNKNOWN').allowed, false)
  assert.equal(evaluateLicenseExpression('(Hippocratic-2.1 OR CC-BY-4.0)').allowed, false)
  assert.equal(evaluateLicenseExpression('GPL-3.0-only OR MIT AND GPL-2.0-only').allowed, false)
})

test('evaluateLicenseExpression_malformedSyntax_rejected', () => {
  for (const expr of ['MIT OR', '(MIT', 'MIT GPL-3.0', '()', 'MIT WITH LLVM-exception']) {
    const res = evaluateLicenseExpression(expr)
    assert.equal(res.allowed, false, `expected ${expr} to be rejected`)
    assert.ok(res.reason)
  }
})

test('classifyLicenseText_knownPermissiveAndDisallowedTexts_classified', () => {
  assert.equal(classifyLicenseText(MIT_TEXT), 'MIT')
  assert.equal(classifyLicenseText(ISC_TEXT), 'ISC')
  assert.equal(classifyLicenseText(ZERO_BSD_TEXT), '0BSD')
  assert.equal(classifyLicenseText(BSD2_TEXT), 'BSD-2-Clause')
  assert.equal(classifyLicenseText(BSD3_TEXT), 'BSD-3-Clause')
  assert.equal(classifyLicenseText(APACHE2_TEXT), 'Apache-2.0')
  assert.equal(classifyLicenseText(YAML_DUAL_TEXT), 'MIT AND Apache-2.0')
  assert.equal(classifyLicenseText('Blue Oak Model License\nVersion 1.0.0\n'), 'BlueOak-1.0.0')
  assert.equal(classifyLicenseText('CC0 1.0 Universal\nPublic Domain Dedication\n'), 'CC0-1.0')
  assert.equal(
    classifyLicenseText('This is free and unencumbered software released into the public domain.'),
    'Unlicense',
  )
  assert.equal(
    classifyLicenseText('PYTHON SOFTWARE FOUNDATION LICENSE VERSION 2'),
    'Python-2.0',
  )
  assert.equal(classifyLicenseText(HIPPOCRATIC_TEXT), 'Hippocratic-2.1')
  assert.equal(classifyLicenseText('Custom proprietary terms only.'), 'UNKNOWN')
})

test('classifyLicenseText_nonOsiAndCopyleftMarkers_failClosed', () => {
  assert.equal(classifyLicenseText(BSD4_TEXT), 'UNKNOWN')
  assert.equal(classifyLicenseText(JSON_LICENSE_TEXT), 'UNKNOWN')
  assert.equal(classifyLicenseText(APACHE_MENTION_PROPRIETARY_TEXT), 'UNKNOWN')
  assert.equal(classifyLicenseText('GNU General Public License Version 3\n'), 'UNKNOWN')
  assert.equal(classifyLicenseText('GNU Lesser General Public License Version 2.1\n'), 'UNKNOWN')
  assert.equal(classifyLicenseText('GNU Affero General Public License Version 3\n'), 'UNKNOWN')
  assert.equal(classifyLicenseText('Mozilla Public License Version 2.0\n'), 'UNKNOWN')
  assert.equal(classifyLicenseText('Creative Commons Attribution 4.0 International\n'), 'UNKNOWN')
  assert.equal(classifyLicenseText('Business Source License 1.1\n'), 'UNKNOWN')
  assert.equal(classifyLicenseText('Server Side Public License Version 1\n'), 'UNKNOWN')
})

test('classifyLicenseText_iscConditionalVariant_failsClosed', () => {
  const conditionalIsc = `Copyright (c) 2025 Example Author

Permission to use, copy, modify, and distribute this software for any
purpose with or without fee is hereby granted, provided that you include
a link to our sponsor site in every binary build.
`
  assert.equal(classifyLicenseText(conditionalIsc), 'UNKNOWN')
  assert.equal(evaluateLicenseExpression(classifyLicenseText(conditionalIsc)).allowed, false)
})

test('collectJsDependencies_multiPartLicenseFilenamesAndUnlicense_handled', (t) => {
  const gplSuffixRoot = makeTree(t, {
    ...makeMinimalLockfile({ omitLicense: true, includeLicenseFile: true }),
    'node_modules/.pnpm/webgl-constants@1.1.1/node_modules/webgl-constants/LICENSE-GPL-3.0':
      'GNU General Public License Version 3\n',
  })
  const gplSuffixDep = collectJsDependencies(gplSuffixRoot).find((d) => d.name === 'webgl-constants')
  assert.equal(gplSuffixDep.license, 'UNKNOWN')
  assert.equal(evaluateLicenseExpression(gplSuffixDep.license).allowed, false)

  for (const [filename, content, expected] of [
    ['COPYING.GPLv3', 'GNU General Public License Version 3\n', 'UNKNOWN'],
    ['LICENSE-GPL-2.0.txt', 'GNU General Public License Version 2\n', 'UNKNOWN'],
    ['COPYING.LESSER', 'GNU Lesser General Public License Version 2.1\n', 'UNKNOWN'],
    ['LICENSE-Apache-2.0', APACHE2_TEXT, 'Apache-2.0 AND MIT'],
    ['LICENSE-BSD-3-Clause', BSD3_TEXT, 'BSD-3-Clause AND MIT'],
    ['LICENSE-GUIDE.md', 'Custom proprietary notes unrelated to licensing.\n', 'MIT'],
  ]) {
    const dir = makeTree(t, {
      ...makeMinimalLockfile({ omitLicense: true, includeLicenseFile: true }),
      [`node_modules/.pnpm/webgl-constants@1.1.1/node_modules/webgl-constants/${filename}`]: content,
    })
    const dep = collectJsDependencies(dir).find((d) => d.name === 'webgl-constants')
    assert.equal(dep.license, expected, filename)
  }

  for (const filename of ['UNLICENSE', 'UNLICENSE.txt']) {
    const dir = makeTree(t, {
      ...makeMinimalLockfile({ omitLicense: true, includeLicenseFile: false }),
      [`node_modules/.pnpm/webgl-constants@1.1.1/node_modules/webgl-constants/${filename}`]:
        'This is free and unencumbered software released into the public domain.\n',
    })
    const dep = collectJsDependencies(dir).find((d) => d.name === 'webgl-constants')
    assert.equal(dep.license, 'Unlicense', filename)
    assert.equal(evaluateLicenseExpression(dep.license).allowed, true, filename)
  }
})

test('parsePnpmLockfile_missingSnapshotEntry_throwsClearError', () => {
  const lockfile = [
    "lockfileVersion: '9.0'",
    'importers:',
    '  packages/web:',
    '    dependencies:',
    '      parent-pkg:',
    '        specifier: 1.0.0',
    '        version: 1.0.0',
    'snapshots:',
    '  parent-pkg@1.0.0:',
    '    dependencies:',
    '      missing-child: 2.3.4',
  ].join('\n')

  assert.throws(
    () => parsePnpmLockfile(lockfile),
    /Missing snapshot entry in pnpm-lock\.yaml: "missing-child@2\.3\.4"/,
  )
})

test('collectJsDependencies_siblingDisallowedOrUnrecognizedLicenseFile_notMaskedByMit', (t) => {
  const gplRoot = makeTree(t, {
    ...makeMinimalLockfile({ omitLicense: true, includeLicenseFile: true }),
    'node_modules/.pnpm/webgl-constants@1.1.1/node_modules/webgl-constants/COPYING':
      'GNU General Public License Version 3\n',
  })
  const gplDep = collectJsDependencies(gplRoot).find((d) => d.name === 'webgl-constants')
  assert.equal(gplDep.license, 'UNKNOWN')
  assert.equal(evaluateLicenseExpression(gplDep.license).allowed, false)

  const customRoot = makeTree(t, {
    ...makeMinimalLockfile({ omitLicense: true, includeLicenseFile: true }),
    'node_modules/.pnpm/webgl-constants@1.1.1/node_modules/webgl-constants/COPYING':
      'Custom proprietary terms for commercial redistribution only.\n',
  })
  const customDep = collectJsDependencies(customRoot).find((d) => d.name === 'webgl-constants')
  assert.equal(customDep.license, 'UNKNOWN')
  assert.equal(evaluateLicenseExpression(customDep.license).allowed, false)
})

test('parsePnpmLockfile_npmAliases_resolveRealPackageAndTransitiveDeps', () => {
  const lockfile = [
    "lockfileVersion: '9.0'",
    '',
    'importers:',
    '',
    '  packages/web:',
    '    dependencies:',
    '      direct-alias:',
    '        specifier: npm:direct-real@^1.0.0',
    '        version: direct-real@1.0.0',
    '      wrapper-pkg:',
    '        specifier: 2.0.0',
    '        version: 2.0.0',
    '',
    'snapshots:',
    '',
    '  direct-real@1.0.0:',
    '    dependencies:',
    '      direct-leaf: 0.1.0',
    '',
    '  direct-leaf@0.1.0: {}',
    '',
    '  wrapper-pkg@2.0.0:',
    '    dependencies:',
    '      string-width-cjs: string-width@4.2.3',
    "      scoped-alias: '@scope/real-pkg@1.2.3(react@19.0.0)'",
    '',
    '  string-width@4.2.3:',
    '    dependencies:',
    '      emoji-regex: 8.0.0',
    '',
    '  emoji-regex@8.0.0: {}',
    '',
    "  '@scope/real-pkg@1.2.3(react@19.0.0)':",
    '    dependencies:',
    '      scoped-leaf: 3.0.0',
    '',
    '  scoped-leaf@3.0.0: {}',
    '',
  ].join('\n')

  const parsed = parsePnpmLockfile(lockfile)
  const keys = parsed.map((p) => `${p.name}@${p.version}`).sort()
  assert.deepEqual(keys, [
    '@scope/real-pkg@1.2.3',
    'direct-leaf@0.1.0',
    'direct-real@1.0.0',
    'emoji-regex@8.0.0',
    'scoped-leaf@3.0.0',
    'string-width@4.2.3',
    'wrapper-pkg@2.0.0',
  ])
})

test('extractNoticeSummary_filtersBoilerplateAndSanitizesEmDash', (t) => {
  const dir = makeTree(t, {
    LICENSE: [
      APACHE2_TEXT,
      '   copyright license to reproduce, prepare Derivative Works of,',
      'copyright staring in 2011 when the project was ported over:',
      'Copyright 2012-2015 The Prometheus Authors \u2014 Core',
    ].join('\n'),
    NOTICE: [
      'Prometheus library',
      'Copyright 2012-2015 The Prometheus Authors \u2014 Core',
      'This product includes software developed at SoundCloud Ltd. (http://soundcloud.com/).',
    ].join('\n'),
  })

  const summary = extractNoticeSummary(dir, { author: 'Ignored Author' })
  assert.ok(summary.includes('Copyright 2012-2015 The Prometheus Authors - Core'))
  assert.ok(summary.includes('This product includes software developed at SoundCloud Ltd.'))
  assert.equal(summary.includes('copyright license to reproduce'), false)
  assert.equal(summary.includes('copyright staring in 2011'), false)
  assert.equal(summary.includes('[yyyy]'), false)
  assert.equal(summary.includes('\u2014'), false)
  assert.equal(
    summary.split('Copyright 2012-2015 The Prometheus Authors - Core').length - 1,
    1,
  )
})

test('extractNoticeSummary_extractsMidLineCopyrightAndFiltersProseAndHeadings', (t) => {
  const dir = makeTree(t, {
    'LICENSE.md': [
      '(MIT)',
      'Original code Copyright Julian Gruber <julian@juliangruber.com>',
      'Port to TypeScript Copyright Isaac Z. Schlueter <i@izs.me>',
      'Easing equations Copyright (c) 2001 Robert Penner http://robertpenner.com/easing/',
      '2. Grant of Copyright License. Subject to the terms and conditions of',
      'submitted to Licensor for inclusion in the Work by the copyright owner',
      'That work is also covered by the Apache 2 License, following copyright:',
      'A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT',
    ].join('\n'),
  })

  const summary = extractNoticeSummary(dir, { name: 'balanced-match' })
  assert.equal(
    summary,
    [
      'Original code Copyright Julian Gruber <julian@juliangruber.com>',
      'Port to TypeScript Copyright Isaac Z. Schlueter <i@izs.me>',
      'Easing equations Copyright (c) 2001 Robert Penner http://robertpenner.com/easing/',
    ].join('; '),
  )
})

test('extractNoticeSummary_blueOakHeading_fallsBackToAuthorOrMetadataMessage', (t) => {
  const dir = makeTree(t, {
    'LICENSE.md': [
      '# Blue Oak Model License',
      'Version 1.0.0',
      '## Copyright',
      'Each contributor licenses you to do everything with this software that would otherwise infringe that contributor copyright in it.',
    ].join('\n'),
  })

  assert.equal(
    extractNoticeSummary(dir, { name: 'lru-cache', author: 'Isaac Z. Schlueter <i@izs.me>' }),
    'Author: Isaac Z. Schlueter',
  )
  assert.equal(
    extractNoticeSummary(dir, { name: 'no-author' }),
    'No copyright line found in package metadata.',
  )
})

test('extractNoticeSummary_noLicenseFile_fallsBackToPackageAuthor', (t) => {
  const dir = makeTree(t, {
    'package.json': JSON.stringify({ name: 'demo', author: 'Jane Doe <jane@example.com>' }),
  })
  assert.equal(
    extractNoticeSummary(dir, { name: 'demo', author: 'Jane Doe <jane@example.com>' }),
    'Author: Jane Doe',
  )
  assert.equal(extractNoticeSummary(dir, { name: 'demo' }), 'No copyright line found in package metadata.')
})

test('parsePnpmLockfile_excludesDevDepsAndWorkspaceLinks', () => {
  const text = makeMinimalLockfile()['pnpm-lock.yaml']
  const parsed = parsePnpmLockfile(text)
  const keys = parsed.map((p) => `${p.name}@${p.version}`).sort()
  assert.deepEqual(keys, ['@scope/helper@1.0.0', 'webgl-constants@1.1.1'])
})

test('collectJsDependencies_missingLicenseField_fallsBackToLicenseFile', (t) => {
  const root = makeTree(
    t,
    makeMinimalLockfile({ omitLicense: true, includeLicenseFile: true }),
  )
  const deps = collectJsDependencies(root)
  const webgl = deps.find((d) => d.name === 'webgl-constants')
  assert.ok(webgl)
  assert.equal(webgl.version, '1.1.1')
  assert.equal(webgl.license, 'MIT')
  assert.ok(webgl.notice.includes('Copyright (c) 2019 Tim van Scherpenzeel'))
  assert.equal(deps.some((d) => d.name === 'caniuse-lite'), false)
})

test('collectJsDependencies_explicitDisallowedLicense_notOverriddenByLicenseFile', (t) => {
  const root = makeTree(
    t,
    makeMinimalLockfile({ pkgLicense: 'Hippocratic-2.1', includeLicenseFile: true }),
  )
  const deps = collectJsDependencies(root)
  const webgl = deps.find((d) => d.name === 'webgl-constants')
  assert.equal(webgl.license, 'Hippocratic-2.1')
})

test('collectJsDependencies_legacyLicensesArray_resolved', (t) => {
  const allowedRoot = makeTree(t, {
    'pnpm-lock.yaml': [
      "lockfileVersion: '9.0'",
      'importers:',
      '  packages/web:',
      '    dependencies:',
      '      legacy-pkg:',
      '        specifier: 1.0.0',
      '        version: 1.0.0',
      'snapshots:',
      '  legacy-pkg@1.0.0: {}',
    ].join('\n'),
    'node_modules/.pnpm/legacy-pkg@1.0.0/node_modules/legacy-pkg/package.json': JSON.stringify({
      name: 'legacy-pkg',
      version: '1.0.0',
      licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }],
    }),
  })
  const allowedDeps = collectJsDependencies(allowedRoot)
  assert.equal(allowedDeps[0].license, 'MIT AND Apache-2.0')
  assert.equal(evaluateLicenseExpression(allowedDeps[0].license).allowed, true)

  const mixedRoot = makeTree(t, {
    'pnpm-lock.yaml': [
      "lockfileVersion: '9.0'",
      'importers:',
      '  packages/web:',
      '    dependencies:',
      '      legacy-pkg:',
      '        specifier: 1.0.0',
      '        version: 1.0.0',
      'snapshots:',
      '  legacy-pkg@1.0.0: {}',
    ].join('\n'),
    'node_modules/.pnpm/legacy-pkg@1.0.0/node_modules/legacy-pkg/package.json': JSON.stringify({
      name: 'legacy-pkg',
      version: '1.0.0',
      licenses: [{ type: 'MIT' }, { type: 'GPL-3.0-only' }],
    }),
  })
  const mixedDeps = collectJsDependencies(mixedRoot)
  assert.equal(mixedDeps[0].license, 'MIT AND GPL-3.0-only')
  assert.equal(evaluateLicenseExpression(mixedDeps[0].license).allowed, false)
})

test('collectJsDependencies_missingInstalledPackage_throwsClearError', (t) => {
  const files = makeMinimalLockfile({ omitLicense: true, includeLicenseFile: true })
  delete files['node_modules/.pnpm/webgl-constants@1.1.1/node_modules/webgl-constants/package.json']
  const root = makeTree(t, files)
  assert.throws(() => collectJsDependencies(root), /webgl-constants@1\.1\.1/)
})

test('collectGoDependencies_pinsLinuxAmd64Cgo0AndSkipsMainModule', (t) => {
  const root = makeTree(t, {
    'modcache/gopkg.in/yaml.v3@v3.0.1/LICENSE': YAML_DUAL_TEXT,
    'modcache/gopkg.in/yaml.v3@v3.0.1/NOTICE': 'Copyright 2011-2016 Canonical Ltd.\n',
    'modcache/github.com/prometheus/procfs@v0.21.1/LICENSE': APACHE2_TEXT,
    'modcache/github.com/prometheus/procfs@v0.21.1/NOTICE':
      'Copyright 2014-2015 The Prometheus Authors\n\nThis product includes software developed at\nSoundCloud Ltd. (http://soundcloud.com/).\n',
  })

  let captured = null
  const modules = collectGoDependencies(root, {
    runGoList(args, options) {
      captured = { args, options }
      return [
        `github.com/hervehildenbrand/netstatex\t\t${path.join(root, 'services/netstatex')}`,
        `gopkg.in/yaml.v3\tv3.0.1\t${path.join(root, 'modcache/gopkg.in/yaml.v3@v3.0.1')}`,
        `github.com/prometheus/procfs\tv0.21.1\t${path.join(root, 'modcache/github.com/prometheus/procfs@v0.21.1')}`,
        `github.com/prometheus/procfs\tv0.21.1\t${path.join(root, 'modcache/github.com/prometheus/procfs@v0.21.1')}`,
      ].join('\n')
    },
  })

  assert.equal(captured.options.env.GOOS, 'linux')
  assert.equal(captured.options.env.GOARCH, 'amd64')
  assert.equal(captured.options.env.CGO_ENABLED, '0')
  assert.deepEqual(
    modules.map((m) => [m.name, m.version, m.license]),
    [
      ['github.com/prometheus/procfs', 'v0.21.1', 'Apache-2.0'],
      ['gopkg.in/yaml.v3', 'v3.0.1', 'MIT AND Apache-2.0'],
    ],
  )
  assert.ok(!JSON.stringify(modules).includes(root))
})

test('renderNoticesMarkdown_isDeterministicAndFreeOfEmDashAndLocalPaths', () => {
  const a = renderNoticesMarkdown({
    title: 'Third-Party Notices',
    intro: 'Generated notices.',
    jsPackages: [
      { name: 'z-pkg', version: '2.0.0', license: 'MIT', notice: 'Copyright 2025 Z' },
      { name: 'a-pkg', version: '1.0.0', license: 'ISC', notice: 'Copyright 2025 A \u2014 Team' },
    ],
    goModules: [
      { name: 'gopkg.in/yaml.v3', version: 'v3.0.1', license: 'MIT AND Apache-2.0', notice: 'Copyright 2011 Canonical Ltd.' },
    ],
  })
  const b = renderNoticesMarkdown({
    title: 'Third-Party Notices',
    intro: 'Generated notices.',
    jsPackages: [
      { name: 'a-pkg', version: '1.0.0', license: 'ISC', notice: 'Copyright 2025 A \u2014 Team' },
      { name: 'z-pkg', version: '2.0.0', license: 'MIT', notice: 'Copyright 2025 Z' },
    ],
    goModules: [
      { name: 'gopkg.in/yaml.v3', version: 'v3.0.1', license: 'MIT AND Apache-2.0', notice: 'Copyright 2011 Canonical Ltd.' },
    ],
  })

  assert.equal(a, b)
  assert.equal(a.includes('\u2014'), false)
  assert.match(a, /a-pkg.*1\.0\.0.*ISC/)
  assert.match(a, /gopkg\.in\/yaml\.v3.*v3\.0\.1.*MIT AND Apache-2\.0/)
  assert.ok(a.indexOf('a-pkg') < a.indexOf('z-pkg'))
  assert.ok(a.endsWith('\n'))
})

test('runLicenseCheck_writeThenCheckAndDriftDetectionForBothFiles', (t) => {
  const root = makeTree(t, {
    ...makeMinimalLockfile({ omitLicense: true, includeLicenseFile: true }),
    'modcache/github.com/prometheus/procfs@v0.21.1/LICENSE': APACHE2_TEXT,
    'modcache/github.com/prometheus/procfs@v0.21.1/NOTICE': 'Copyright 2014-2015 The Prometheus Authors\n',
  })
  const runGoList = () =>
    `github.com/prometheus/procfs\tv0.21.1\t${path.join(root, 'modcache/github.com/prometheus/procfs@v0.21.1')}\n`

  // Missing notices files fail --check
  const missing = runLicenseCheck({ root, mode: 'check', runGoList })
  assert.equal(missing.ok, false)
  assert.equal(missing.exitCode, 1)
  assert.ok(missing.problems.some((p) => p.includes('THIRD_PARTY_NOTICES.md')))
  assert.ok(missing.problems.some((p) => p.includes('services/netstatex/THIRD_PARTY_NOTICES.md')))

  // --write creates both files cleanly
  const written = runLicenseCheck({ root, mode: 'write', runGoList })
  assert.equal(written.ok, true)
  assert.equal(written.exitCode, 0)
  const rootNoticesPath = path.join(root, 'THIRD_PARTY_NOTICES.md')
  const goNoticesPath = path.join(root, 'services/netstatex/THIRD_PARTY_NOTICES.md')
  assert.equal(existsSync(rootNoticesPath), true)
  assert.equal(existsSync(goNoticesPath), true)

  const rootText = readFileSync(rootNoticesPath, 'utf8')
  const goText = readFileSync(goNoticesPath, 'utf8')
  assert.ok(rootText.includes('webgl-constants'))
  assert.ok(rootText.includes('github.com/prometheus/procfs'))
  assert.equal(rootText.includes(root), false)
  assert.equal(rootText.includes('\u2014'), false)
  assert.ok(goText.includes('github.com/prometheus/procfs'))
  assert.equal(goText.includes('webgl-constants'), false)
  assert.equal(goText.includes(root), false)
  assert.equal(goText.includes('\u2014'), false)

  // --check passes when fresh
  const fresh = runLicenseCheck({ root, mode: 'check', runGoList })
  assert.equal(fresh.ok, true)
  assert.equal(fresh.exitCode, 0)

  // Drift in root notices fails --check
  writeFileSync(rootNoticesPath, `${rootText}\n<!-- drift -->\n`, 'utf8')
  const rootDrift = runLicenseCheck({ root, mode: 'check', runGoList })
  assert.equal(rootDrift.ok, false)
  assert.ok(rootDrift.problems.some((p) => p.includes('THIRD_PARTY_NOTICES.md')))

  // Restore root, drift collector notices -> fails --check
  writeFileSync(rootNoticesPath, rootText, 'utf8')
  writeFileSync(goNoticesPath, `${goText}\n<!-- drift -->\n`, 'utf8')
  const goDrift = runLicenseCheck({ root, mode: 'check', runGoList })
  assert.equal(goDrift.ok, false)
  assert.ok(goDrift.problems.some((p) => p.includes('services/netstatex/THIRD_PARTY_NOTICES.md')))
})

test('runLicenseCheck_disallowedLicense_failsWithoutWritingFiles', (t) => {
  const root = makeTree(
    t,
    makeMinimalLockfile({ pkgLicense: 'Hippocratic-2.1', includeLicenseFile: true }),
  )
  const res = runLicenseCheck({ root, mode: 'write', noGo: true })
  assert.equal(res.ok, false)
  assert.equal(res.exitCode, 1)
  assert.ok(res.problems.some((p) => p.includes('webgl-constants') && p.includes('Hippocratic-2.1')))
  assert.equal(existsSync(path.join(root, 'THIRD_PARTY_NOTICES.md')), false)
})

test('cli_writeCheckNoGoAndInvalidFlags', (t) => {
  const root = makeTree(
    t,
    makeMinimalLockfile({ omitLicense: true, includeLicenseFile: true }),
  )

  const writeRes = spawnSync(process.execPath, [SCRIPT_PATH, '--root', root, '--write', '--no-go'], {
    encoding: 'utf8',
  })
  assert.equal(writeRes.status, 0, writeRes.stderr)
  assert.equal(existsSync(path.join(root, 'THIRD_PARTY_NOTICES.md')), true)
  assert.equal(existsSync(path.join(root, 'services/netstatex/THIRD_PARTY_NOTICES.md')), false)

  const checkRes = spawnSync(process.execPath, [SCRIPT_PATH, '--root', root, '--check', '--no-go'], {
    encoding: 'utf8',
  })
  assert.equal(checkRes.status, 0, checkRes.stderr)

  const conflictRes = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--root', root, '--write', '--check', '--no-go'],
    { encoding: 'utf8' },
  )
  assert.equal(conflictRes.status, 1)

  const unknownFlagRes = spawnSync(process.execPath, [SCRIPT_PATH, '--bogus'], {
    encoding: 'utf8',
  })
  assert.equal(unknownFlagRes.status, 1)
})
