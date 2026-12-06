import {
  confluenceHtmlToMarkdown,
  confluencePageId,
  hasContent,
  redactSecrets,
  removeLines,
  templateCandidateLines,
  tinyLinkToId,
} from '../confluenceFormat.js';

const convert = (html: string) => {
  const ctx = { infoEmojis: new Set(['warning']), pageLinks: new Set<string>(), warnings: [] };
  return { markdown: confluenceHtmlToMarkdown(html, ctx), ctx };
};

describe('confluence format', () => {
  it('decodes tiny links and page URLs to page IDs', () => {
    expect(tinyLinkToId('AoCzVQ')).toBe('1437827074');
    expect(confluencePageId('https://acme.atlassian.net/wiki/spaces/IM/pages/1625686017')).toBe(
      '1625686017',
    );
    expect(confluencePageId('https://acme.atlassian.net/wiki/x/AoCzVQ')).toBe('1437827074');
    expect(
      confluencePageId('https://acme.atlassian.net/wiki/pages/viewpage.action?pageId=42'),
    ).toBe('42');
    expect(confluencePageId('https://example.com/pages/1')).toBeUndefined();
  });

  it('converts panels, mentions, emojis, media and macros', () => {
    const { markdown, ctx } = convert(
      '<div data-type="panel-note"><h2>Sorunun Özeti</h2><p><strong>Sorun:</strong> hata</p></div>' +
        '<h2><span data-type="emoji" data-shortname=":pencil:">📝</span> Postmortem report</h2>' +
        '<p><span data-type="emoji" data-shortname=":warning:">:warning:</span> Dikkat ' +
        '<span data-type="mention" data-user-id="1">@Furkan Setbaşı</span></p>' +
        '<div data-type="extension" data-extension-key="toc" data-parameters="{}"></div>' +
        '<figure data-type="media-single"><div data-type="media" data-id="x" data-alt="image-1.png"></div></figure>' +
        '<figure data-type="media-single"><div data-type="media" data-id="y"></div></figure>' +
        '<div data-type="extension" data-extension-key="jira" data-parameters="{&quot;macroParams&quot;:{&quot;jqlQuery&quot;:{&quot;value&quot;:&quot;project = DJ&quot;}}}"></div>' +
        '<div data-type="extension" data-extension-key="roadmap"></div>' +
        '<pre><code class="language-sql">SELECT 1</code></pre>',
    );
    expect(markdown).toContain('> [!NOTE]\n> ## Sorunun Özeti\n>\n> **Sorun:** hata');
    expect(markdown).toContain('## Postmortem report');
    expect(markdown).toContain(':warning: Dikkat @Furkan Setbaşı');
    expect(markdown).not.toContain('📝');
    expect(markdown).toContain('[resim: image-1.png]');
    expect(markdown).toContain('[resim]');
    expect(markdown).toContain('[jira-query: project = DJ]');
    expect(markdown).toContain('[macro: roadmap]');
    expect(markdown).toContain('```sql\nSELECT 1\n```');
    expect(ctx.warnings).toEqual(['unknown macro "roadmap"']);
  });

  it('rewrites Confluence, Jira and Slack links', () => {
    const { markdown, ctx } = convert(
      '<p><a href="https://acme.atlassian.net/wiki/spaces/Loyalty/pages/814284803" ' +
        'data-confluence-metadata="{&quot;contentTitle&quot;:&quot;Kupon&quot;}">Kupon</a> ' +
        '<a href="https://acme.atlassian.net/browse/IM-243">IM-243</a> ' +
        '<a href="https://pttemyazilim.slack.com/archives/C0A5MJ5T7L4/p1795182093798789">https://pttemyazilim.slack.com/archives/C0A5MJ5T7L4/p1795182093798789</a> ' +
        '<a href="https://example.com/x">rapor</a></p>' +
        '<p><a class="confluence-userlink user-mention" data-account-id="1" href="https://x/people/1">Emre &Ouml;zdeveci</a> ok</p>',
    );
    expect(markdown).toContain(
      '[Kupon](confluence:814284803) IM-243 slack:C0A5MJ5T7L4/1795182093.798789 [rapor](https://example.com/x)',
    );
    expect(markdown).toContain('@Emre Özdeveci ok');
    expect(Array.from(ctx.pageLinks)).toEqual(['814284803']);
  });

  it('keeps simple tables as GFM and turns complex two-column tables into sections', () => {
    const simple = convert(
      '<table><tbody><tr><th><p>Incident ID</p></th><td><p>IM-243</p></td></tr>' +
        '<tr><td><p>Priority</p></td><td><p>Medium</p></td></tr></tbody></table>',
    ).markdown;
    expect(simple).toBe('| Incident ID | IM-243 |\n| --- | --- |\n| Priority | Medium |');

    const complex = convert(
      '<table><thead><tr><th><p>Instructions</p></th><th><p>Report</p></th></tr></thead><tbody>' +
        '<tr><td><h3><span data-type="emoji" data-shortname=":eye:">👁</span> Detection</h3><p>Sorun Tespiti</p></td>' +
        '<td><p>Alarmla değil.</p><ul><li><p>Gecikme 6,5 saat.</p></li></ul></td></tr></tbody></table>',
    ).markdown;
    expect(complex).toBe('### Detection\n\nSorun Tespiti\n\nAlarmla değil.\n\n- Gecikme 6,5 saat.');
  });

  it('turns complex multi-column tables into row sections', () => {
    const markdown = convert(
      '<table><tr><th>Servis</th><th>Sorumluluk</th><th>Not</th></tr>' +
        '<tr><td>core</td><td><ul><li>kupon</li><li>kampanya</li></ul></td><td>-</td></tr></table>',
    ).markdown;
    expect(markdown).toBe('#### core\n\n**Sorumluluk:**\n\n- kupon\n- kampanya\n\n**Not:** -');
  });

  it('detects empty content and removes template lines', () => {
    expect(hasContent('## Başlık\n\n[resim: a.png]\n\n[macro: x]\n\n> [!NOTE]')).toBe(false);
    expect(hasContent('## Başlık\n\nBir cümle.')).toBe(true);
    const markdown =
      '### Impact\n\nIncident Impact Detayları\n\n- Gerçek içerik burada\n\n```\nIncident Impact Detayları\n```';
    expect(templateCandidateLines(markdown, 12)).toEqual([
      'Incident Impact Detayları',
      'Gerçek içerik burada',
    ]);
    expect(removeLines(markdown, (line) => line === 'Incident Impact Detayları')).toBe(
      '### Impact\n\n- Gerçek içerik burada\n\n```\nIncident Impact Detayları\n```',
    );
  });

  it('redacts secret values and secret table columns', () => {
    const { markdown, count } = redactSecrets(
      [
        'password: abc123 ve **Şifre:** gizli1',
        'Server=db;User Id=app;Password=s3cr3t;',
        'Parola hatalı uyarısı alınıyor.',
        'token:',
        '',
        '| Servis | Password |',
        '| --- | --- |',
        '| redis | r3dis |',
        '| pg | - |',
        '',
        '```',
        'api_key = "k-123"',
        '```',
      ].join('\n'),
    );
    expect(markdown).toBe(
      [
        'password: [redacted] ve **Şifre:** [redacted]',
        'Server=db;User Id=app;Password=[redacted];',
        'Parola hatalı uyarısı alınıyor.',
        'token:',
        '',
        '| Servis | Password |',
        '| --- | --- |',
        '| redis | [redacted] |',
        '| pg | - |',
        '',
        '```',
        'api_key = [redacted]',
        '```',
      ].join('\n'),
    );
    expect(count).toBe(5);
  });
});
