const fs = require('fs');
const path = require('path');

exports.publish = function (taffyData, opts) {
  // Remove undocumented internal entries
  taffyData({ undocumented: true }).remove();

  const allDocs = taffyData().get();

  // Group entries by file path so every JS file becomes a Repo-Map card
  const filesMap = new Map();

  for (const item of allDocs) {
    if (!item.meta || !item.meta.path || !item.meta.filename) continue;
    const relDir = path.relative(process.cwd(), item.meta.path);
    const filePath = path.join(relDir, item.meta.filename).replace(/\\/g, '/');

    if (!filesMap.has(filePath)) {
      filesMap.set(filePath, {
        filePath,
        moduleName: null,
        description: '',
        requires: [],
        exports: [],
      });
    }

    const entry = filesMap.get(filePath);

    if (item.kind === 'module' || item.kind === 'file') {
      if (item.name && item.kind === 'module') entry.moduleName = item.name;
      if (item.description || item.fileoverview) {
        entry.description = (item.description || item.fileoverview).replace(/<[^>]*>/g, '').trim();
      }
      if (Array.isArray(item.requires)) {
        entry.requires.push(...item.requires.map((r) => r.replace(/^module:/, '')));
      }
    } else if (['function', 'class', 'constant', 'typedef'].includes(item.kind)) {
      const params = Array.isArray(item.params)
        ? item.params.map((p) => `${p.name}${p.optional ? '?' : ''}`).join(', ')
        : '';
      const sig = item.kind === 'function' ? `${item.name}(${params})` : `${item.name} [${item.kind}]`;
      const desc = (item.description || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
      entry.exports.push({ sig, desc, kind: item.kind });
    }
  }

  const modules = Array.from(filesMap.values()).sort((a, b) => a.filePath.localeCompare(b.filePath));

  // Build plain-text Markdown Repo-Map for one-click copying into AI chats
  const markdownMap = modules
    .map((m) => {
      const lines = [`### ${m.filePath}${m.moduleName ? ` (\`${m.moduleName}\`)` : ''}`];
      if (m.description) lines.push(m.description);
      if (m.requires.length) lines.push(`- **Imports/Requires:** ${[...new Set(m.requires)].join(', ')}`);
      if (m.exports.length) {
        lines.push('- **Symbols:**');
        m.exports.forEach((e) => lines.push(`  - \`${e.sig}\`${e.desc ? `: ${e.desc}` : ''}`));
      }
      return lines.join('\n');
    })
    .join('\n\n');

  const escapeHtml = (str) =>
    String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const cardsHtml = modules
    .map((m) => {
      const reqs = [...new Set(m.requires)];
      const searchBlob = `${m.filePath} ${m.moduleName || ''} ${m.description} ${reqs.join(' ')} ${m.exports
        .map((e) => `${e.sig} ${e.desc}`)
        .join(' ')}`.toLowerCase();

      return `
      <article class="card" data-search="${escapeHtml(searchBlob)}">
        <div class="card-header">
          <span class="file-path">${escapeHtml(m.filePath)}</span>
          ${m.moduleName ? `<span class="badge">${escapeHtml(m.moduleName)}</span>` : ''}
        </div>
        <p class="desc">${escapeHtml(m.description) || '<em>No module description provided.</em>'}</p>
        ${
          reqs.length
            ? `<div class="meta"><strong>Requires:</strong> ${reqs
                .map((r) => `<code>${escapeHtml(r)}</code>`)
                .join(' ')}</div>`
            : ''
        }
        ${
          m.exports.length
            ? `<ul class="exports">${m.exports
                .map(
                  (e) =>
                    `<li><code>${escapeHtml(e.sig)}</code>${
                      e.desc ? ` — <span>${escapeHtml(e.desc)}</span>` : ''
                    }</li>`
                )
                .join('')}</ul>`
            : ''
        }
      </article>`;
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Repo-Map — betterself</title>
  <style>
    :root { --bg: #0d1117; --card: #161b22; --border: #30363d; --text: #e6edf3; --muted: #8b949e; --accent: #58a6ff; }
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); margin: 0; padding: 2rem 1rem; line-height: 1.5; }
    .container { max-width: 1000px; margin: 0 auto; }
    header { display: flex; flex-wrap: wrap; gap: 1rem; justify-content: space-between; align-items: center; margin-bottom: 1.5rem; }
    h1 { margin: 0; font-size: 1.5rem; }
    .controls { display: flex; gap: 0.75rem; width: 100%; margin-bottom: 1.5rem; }
    input[type="search"] { flex: 1; padding: 0.65rem 1rem; border-radius: 8px; border: 1px solid var(--border); background: var(--card); color: var(--text); font-size: 1rem; }
    input[type="search"]:focus { outline: 2px solid var(--accent); border-color: transparent; }
    button { padding: 0.65rem 1rem; border-radius: 8px; border: 1px solid var(--border); background: #238636; color: #fff; font-weight: 600; cursor: pointer; }
    button:hover { background: #2ea043; }
    .stats { color: var(--muted); font-size: 0.9rem; margin-bottom: 1rem; }
    .grid { display: grid; gap: 1rem; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 1.1rem 1.25rem; }
    .card.hidden { display: none; }
    .card-header { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.5rem; align-items: center; margin-bottom: 0.5rem; }
    .file-path { font-family: ui-monospace, SFMono-Regular, monospace; font-weight: 700; color: var(--accent); font-size: 1rem; }
    .badge { font-family: monospace; font-size: 0.8rem; background: #1f2937; border: 1px solid var(--border); padding: 0.15rem 0.5rem; border-radius: 999px; color: var(--muted); }
    .desc { margin: 0.35rem 0 0.75rem; color: var(--text); }
    .meta { font-size: 0.85rem; color: var(--muted); margin-bottom: 0.5rem; }
    .exports { margin: 0.5rem 0 0; padding-left: 1.25rem; font-size: 0.9rem; color: var(--muted); }
    .exports li { margin: 0.2rem 0; }
    code { font-family: ui-monospace, SFMono-Regular, monospace; background: rgba(110,118,129,0.2); padding: 0.1rem 0.35rem; border-radius: 4px; color: #f0f6fc; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>🗺️ Repository Map</h1>
      <button id="copyBtn" type="button">Copy Full Repo-Map (Markdown)</button>
    </header>
    <div class="controls">
      <input id="search" type="search" placeholder="Filter by file path, module name, description, or function..." autofocus />
    </div>
    <div class="stats" id="stats">Showing ${modules.length} of ${modules.length} modules</div>
    <main class="grid" id="grid">
      ${cardsHtml}
    </main>
  </div>
  <textarea id="mdSource" hidden>${escapeHtml(markdownMap)}</textarea>
  <script>
    const input = document.getElementById('search');
    const cards = Array.from(document.querySelectorAll('.card'));
    const stats = document.getElementById('stats');
    const copyBtn = document.getElementById('copyBtn');
    const mdSource = document.getElementById('mdSource');

    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      let visible = 0;
      for (const card of cards) {
        const match = !q || card.dataset.search.includes(q);
        card.classList.toggle('hidden', !match);
        if (match) visible++;
      }
      stats.textContent = \`Showing \${visible} of \${cards.length} modules\`;
    });

    copyBtn.addEventListener('click', async () => {
      await navigator.clipboard.writeText(mdSource.value);
      const orig = copyBtn.textContent;
      copyBtn.textContent = 'Copied!';
      setTimeout(() => (copyBtn.textContent = orig), 1500);
    });
  </script>
</body>
</html>`;

  fs.mkdirSync(opts.destination, { recursive: true });
  fs.writeFileSync(path.join(opts.destination, 'index.html'), html, 'utf8');
  // Also emit raw repo-map.md so you can point AI tools or raw GitHub URLs straight at it
  fs.writeFileSync(path.join(opts.destination, 'repo-map.md'), markdownMap, 'utf8');
};
