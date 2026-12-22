import test from 'node:test';
import assert from 'node:assert/strict';
import { public_permission } from '../core/connectors/permission.js';
import type { SourceDocument } from '../core/connectors/source_document.js';
import { extract_text } from './transports/extractors/file_analysis.js';
import { google_workspace_transport } from './cloud/cloud_transports.js';
import { parse_markdown_sections } from './local/markdown_parser.js';
import { node } from './plan_helpers.js';
import { rss_transport } from './transports/web.js';

const resolve_hostname = async () => [{ address: '140.82.112.5', family: 4 }];

test('HTML entities decode only once and script text is removed', () => {
    const html = '<p>&amp;lt; &lt;ok&gt;</p><script>secret()</script>';
    assert.equal(extract_text('page.html', Buffer.from(html), 'text/html').text, '&lt; <ok>');
});

test('Google Drive query quotes both backslashes and apostrophes', async () => {
    let query = '';
    const transport = new google_workspace_transport('drive', { access_token: 'x', folder_id: "a\\'b", outbound: { resolve_hostname }, fetch: async (url) => { query = new URL(String(url)).searchParams.get('q') ?? ''; return Response.json({ files: [] }); } });
    await transport.list({ search: "x\\'y" });
    assert.ok(query.includes("'a\\\\\\'b' in parents"));
    assert.ok(query.includes("name contains 'x\\\\\\'y'"));
});

test('markdown headings preserve text while handling trailing hashes', () => {
    assert.equal(parse_markdown_sections('# Hello world ###\ntext')[0].heading, 'Hello world');
    assert.equal(parse_markdown_sections('# C#\ntext')[0].heading, 'C#');
    assert.equal(parse_markdown_sections('# C# #\ntext')[0].heading, 'C#');
});

test('markdown section keys are stable across line shifts and disambiguate duplicates', () => {
    const original = parse_markdown_sections('# Alpha\nA\n# Beta\nB');
    const shifted = parse_markdown_sections('# Alpha\nA\n\n# Beta\nB');
    assert.deepEqual(original.map((section) => section.key), ['alpha', 'beta']);
    assert.deepEqual(shifted.map((section) => section.key), original.map((section) => section.key));
    assert.equal(shifted[1].checksum, original[1].checksum);
    assert.equal(shifted[1].start_line, original[1].start_line + 1);
    const duplicates = parse_markdown_sections('# Dup\none\n# Dup\ntwo\n# Dup\nthree');
    assert.deepEqual(duplicates.map((section) => section.key), ['dup', 'dup:2', 'dup:3']);
    assert.deepEqual(duplicates.map((section) => section.content), ['# Dup\none', '# Dup\ntwo', '# Dup\nthree']);
    assert.equal(parse_markdown_sections('# Alpha\n## Child\nbody')[1].key, 'alpha/child');
});

test('markdown node identity ignores line metadata but not permissions or titles', () => {
    const document: SourceDocument = {
        id: 'local:notes.md:1', source_type: 'local_file', external_id: 'notes.md', url: null, title: 'Notes',
        author: null, created_at: 1, updated_at: 2, fetched_at: 3, content: '# Beta\nB', metadata: {},
        permissions: public_permission(), version: 'v', checksum: 'c',
    };
    const make = (metadata: Record<string, unknown>, title = 'Beta', permissions = document.permissions) =>
        node('local', { ...document, permissions }, 'section:beta', 'document:notes.md', '# Beta\nB', { title, checksum: 'section', metadata }).id;
    const original = make({ start_line: 1, end_line: 2 });
    assert.equal(make({ start_line: 20, end_line: 21 }), original);
    assert.notEqual(make({ start_line: 1, end_line: 2 }, 'Other title'), original);
    assert.notEqual(make({ start_line: 1, end_line: 2 }, 'Beta', { ...document.permissions, scope: 'user_only' }), original);
});

test('RSS entities decode only once', async () => {
    const feed = '<rss><channel><item><title>&amp;lt; &lt;ok&gt;</title><link>https://example.org/</link></item></channel></rss>';
    const transport = new rss_transport({ feed_url: 'https://example.org/feed', outbound: { resolve_hostname }, fetch: async () => new Response(feed) });
    assert.equal((await transport.list()).items[0].name, '&lt; <ok>');
});
