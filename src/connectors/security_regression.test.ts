import test from 'node:test';
import assert from 'node:assert/strict';
import { extract_text } from './transports/extractors/file_analysis.js';
import { google_workspace_transport } from './cloud/cloud_transports.js';
import { parse_markdown_sections } from './local/markdown_parser.js';
import { rss_transport } from './transports/web.js';

test('HTML entities decode only once and script text is removed', () => {
    const html = '<p>&amp;lt; &lt;ok&gt;</p><script>secret()</script>';
    assert.equal(extract_text('page.html', Buffer.from(html), 'text/html').text, '&lt; <ok>');
});

test('Google Drive query quotes both backslashes and apostrophes', async () => {
    let query = '';
    const transport = new google_workspace_transport('drive', { access_token: 'x', folder_id: "a\\'b", fetch: async (url) => { query = new URL(String(url)).searchParams.get('q') ?? ''; return Response.json({ files: [] }); } });
    await transport.list({ search: "x\\'y" });
    assert.ok(query.includes("'a\\\\\\'b' in parents"));
    assert.ok(query.includes("name contains 'x\\\\\\'y'"));
});

test('markdown headings preserve text while handling trailing hashes', () => {
    assert.equal(parse_markdown_sections('# Hello world ###\ntext')[0].heading, 'Hello world');
});

test('RSS entities decode only once', async () => {
    const feed = '<rss><channel><item><title>&amp;lt; &lt;ok&gt;</title><link>https://example.org/</link></item></channel></rss>';
    const transport = new rss_transport({ feed_url: 'https://example.org/feed', fetch: async () => new Response(feed) });
    assert.equal((await transport.list()).items[0].name, '&lt; <ok>');
});
