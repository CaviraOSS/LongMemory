import test from 'node:test';
import assert from 'node:assert/strict';
import { rss_transport, sitemap_transport } from './web.js';

const resolve_hostname = async () => [{ address: '140.82.112.5', family: 4 }];

const feed = (xml: string) => new rss_transport({
    feed_url: 'https://blog.example.test/feed.xml',
    requests_per_second: 1_000,
    fetch: async () => new Response(xml, { headers: { 'content-type': 'application/rss+xml' } }),
    outbound: { resolve_hostname },
});

test('feed titles decode numeric references and &apos;', async () => {
    const page = await feed(`<rss><channel><title>Blog</title>
        <item><title>It&#039;s here &#8212; &apos;v2&apos; &#x2764;</title><link>https://blog.example.test/a</link></item>
    </channel></rss>`).list({});
    assert.equal(page.items[0].name, "It's here \u2014 'v2' \u2764");
});

test('zero-padded references decode, and an overlong one is kept', async () => {
    const page = await feed(`<rss><channel>
        <item><title>It&#000000039;s &#x00000027;ok&#x0000000000027; &#99999999999999999999;</title><link>https://blog.example.test/c</link></item>
    </channel></rss>`).list({});
    assert.equal(page.items[0].name, "It's 'ok' &#99999999999999999999;");
});

test('an escaped reference is decoded once, and malformed or unknown ones are kept', async () => {
    const page = await feed(`<rss><channel>
        <item><title>&amp;lt;b&amp;gt; &amp;#039; &#; &#xZZ; &#0; &#1114112; &nbsp;</title><link>https://blog.example.test/b</link></item>
    </channel></rss>`).list({});
    assert.equal(page.items[0].name, '&lt;b&gt; &#039; &#; &#xZZ; &#0; &#1114112; &nbsp;');
});

test('sitemap locations still decode &amp; in query strings', async () => {
    const sitemap = new sitemap_transport({
        sitemap_url: 'https://docs.example.test/sitemap.xml',
        requests_per_second: 1_000,
        fetch: async () => new Response('<urlset><url><loc>https://docs.example.test/p?a=1&amp;b=2</loc></url></urlset>'),
        outbound: { resolve_hostname },
    });
    const page = await sitemap.list({});
    assert.equal(page.items[0].uri, 'https://docs.example.test/p?a=1&b=2');
});
