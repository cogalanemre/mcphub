import {
  customFieldMarkdown,
  extractMentions,
  htmlToMarkdown,
  isPlaceholderOnly,
  parseJiraDate,
  richTextToMarkdown,
} from '../jiraFormat.js';

const noMedia = () => '';

describe('htmlToMarkdown', () => {
  it('converts Jira HTML with mentions, lists, code and tables', () => {
    const html =
      '<p data-local-id="1"><span data-type="mention" data-user-id="x">@Dilan Çetinkaya</span> bak <code>get_products_new.php</code></p>' +
      '<h2>Sonuç</h2><ul><li><p><strong>KK1:</strong> geçti</p></li><li><p>ikinci</p></li></ul>' +
      '<ol start="3"><li><p>üç</p></li></ol>' +
      '<table><thead><tr><th><p><span style="color:#fff">Senaryo</span></p></th><th><p>Sonuç</p></th></tr></thead>' +
      '<tbody><tr><td><p>adda <code>*</code></p><p>ikinci satır</p></td><td><p>a | b</p></td></tr></tbody></table>' +
      '<pre><code class="language-go">func a() {}</code></pre>';
    expect(htmlToMarkdown(html, noMedia)).toBe(
      [
        '@Dilan Çetinkaya bak `get_products_new.php`',
        '',
        '## Sonuç',
        '',
        '- **KK1:** geçti',
        '- ikinci',
        '',
        '3. üç',
        '',
        '| Senaryo | Sonuç |',
        '| --- | --- |',
        '| adda `*`<br>ikinci satır | a \\| b |',
        '',
        '```go',
        'func a() {}',
        '```',
      ].join('\n'),
    );
  });

  it('resolves inline media and renders panels', () => {
    const html =
      '<figure data-type="media-single"><div data-type="media" data-id="uuid-1" data-alt="shot.png"></div></figure>' +
      '<div data-panel-type="warning"><p>dikkat</p></div>';
    const markdown = htmlToMarkdown(html, (media) => `![${media.alt}](../_assets/${media.id}.png)`);
    expect(markdown).toBe('![shot.png](../_assets/uuid-1.png)\n\n> **Uyarı:** dikkat');
  });

  it('keeps markdown bodies as they are', () => {
    expect(richTextToMarkdown('AI Review **tamam**\n', noMedia)).toBe('AI Review **tamam**');
  });
});

describe('custom fields', () => {
  it('renders option objects and lists, skips empty values', () => {
    expect(customFieldMarkdown([], noMedia)).toBeUndefined();
    expect(customFieldMarkdown({ value: 'Prod', child: { value: 'TR' } }, noMedia)).toBe(
      'Prod > TR',
    );
    expect(customFieldMarkdown([{ name: 'a' }, { displayName: 'b' }], noMedia)).toBe('a, b');
    expect(customFieldMarkdown(4, noMedia)).toBe('4');
  });

  it('detects unfilled templates', () => {
    expect(isPlaceholderOnly('[Sorun özeti]\n\n[Mevcut Durum (As-Is)]\n\nAdımlar')).toBe(true);
    expect(isPlaceholderOnly('Ürün adı validasyonu eklendi.')).toBe(false);
  });
});

describe('extractMentions', () => {
  it('finds known issue keys, Slack permalinks and GitLab references', () => {
    const text = [
      'Referans: EPTTDES-61355, UTF-8, DJ-3376 ve DJ-2435te',
      'https://pttemyazilim.slack.com/archives/C08CBED9TMJ/p1795591096606269?thread_ts=1792579401.523269&cid=C08CBED9TMJ',
      'https://gitlab.pttavm.com/discovery-team/product_consumers/-/merge_requests/412',
      'https://gitlab.pttavm.com/discovery-team/product_consumers/-/commits/feature/DJ-3376-stage',
    ].join('\n');
    const mentions = extractMentions(text, {
      projects: new Set(['EPTTDES', 'DJ']),
      selfKey: 'DJ-3376',
      gitlabUrl: 'https://gitlab.pttavm.com',
    });
    expect(mentions.jira).toEqual(['DJ-2435', 'EPTTDES-61355']);
    expect(mentions.slack).toEqual([
      'slack:C08CBED9TMJ/1792579401.523269',
      'slack:C08CBED9TMJ/1795591096.606269',
    ]);
    expect(mentions.gitlab).toEqual([
      'discovery-team/product_consumers',
      'discovery-team/product_consumers!412',
    ]);
  });
});

describe('dates', () => {
  it('parses Jira timestamps', () => {
    expect(parseJiraDate('2026-11-30T15:04+0000')?.toISOString()).toBe('2026-11-30T15:04:00.000Z');
    expect(parseJiraDate('nope')).toBeUndefined();
  });
});
