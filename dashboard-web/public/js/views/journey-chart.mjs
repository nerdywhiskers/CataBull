// Mermaid 11.17.2 is bundled locally. Never interpolate tracker text into diagram syntax.
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
const pct = (n, total) => total ? `${Number((100 * n / total).toFixed(1))}%` : '—';

function branches(j) {
  const total = count(j.applied), interviews = count(j.interviewed);
  const rest = Math.max(0, total - interviews);
  const rows = [
    ['A', 'I', interviews, 'reached interview', total, 'blue'],
    ['A', 'N', rest, 'no interview recorded', total, 'quiet'],
    ['I', 'O', j.offered, 'offer', interviews, 'win'],
    ['I', 'R', j.rejected, 'rejected', interviews, 'loss'],
    ['I', 'P', j.open, 'in progress', interviews, 'quiet'],
    ['I', 'X', j.other, 'other outcomes', interviews, 'quiet'],
    ['N', 'D', j.rejectedWithoutInterview, 'rejected', rest, 'loss'],
    ['N', 'F', j.offeredWithoutInterview, 'offer', rest, 'win'],
    ['N', 'W', j.remaining, 'remaining', rest, 'quiet'],
  ];
  return rows.filter(([, id, n]) => !['X', 'F'].includes(id) || count(n))
    .map(([from, id, n, label, base, tone]) => ({ from, id, n: count(n), tone,
      label: label === 'offer' && n !== 1 ? 'offers' : label, rate: pct(count(n), base) }));
}

export function diagram(j, narrow = false) {
  const rows = branches(j);
  // Group the leaves under their own branch on phones, rather than
  // squeezing a five- to seven-column tree into a single screen.
  const edges = narrow ? rows.filter(b => b.from === 'A').map(b => {
    const outcomes = rows.filter(child => child.from === b.id)
      .map(child => `${child.n} ${child.label} · ${child.rate}`).join('<br/>');
    const title = b.id === 'I' ? 'interviewed' : 'no interview<br/>recorded';
    return `A -->|"${b.rate}"| ${b.id}("${b.n} ${title}<br/>${outcomes}"):::${b.tone}`;
  }) : rows.map(b => `${b.from} -->|"${b.rate}"| ${b.id}("${b.n} ${b.label}"):::${b.tone}`);
  return [
    `flowchart ${narrow ? 'TB' : 'LR'}`,
    `A(["${count(j.applied)} ${j.applied === 1 ? 'application' : 'applications'}"]):::ink`,
    ...edges,
    'classDef ink fill:#102342,color:#fff,stroke:#102342',
    'classDef blue fill:#294BDE,color:#fff,stroke:#294BDE',
    'classDef win fill:#DED3FF,color:#33215D,stroke:#9471E2',
    'classDef loss fill:#FFE7E1,color:#882819,stroke:#C96856',
    'classDef quiet fill:#F8F5ED,color:#102342,stroke:#9C9C99',
  ].join('\n');
}

const stages = { A: 'Applications', I: 'Reached interview', N: 'No interview recorded' };
export function journeyCard(j) {
  if (!j) return '';
  return `<section class="card journey-card">
    <h2>Application journey</h2>
    <a href="#/pipeline/interviews/past">Past interviews · all dates →</a>
    <p>Each application counts once. Percentages use the preceding stage, not the full pipeline.</p>
    ${j.applied ? `<journey-flow aria-hidden="true"></journey-flow>
    <details><summary>View conversion table</summary><table>
    <thead><tr><th>From</th><th>Outcome</th><th>Count</th><th>Rate</th></tr></thead>
    <tbody>${branches(j).map(b => `<tr><td>${stages[b.from]}</td><td>${b.label}</td><td>${b.n}</td><td>${b.rate}</td></tr>`).join('')}</tbody>
    </table></details>` : '<p>No applications in this period.</p>'}
  </section>`;
}

let library, sequence = 0;
function loadMermaid() {
  library ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/mermaid.min.js';
    script.onerror = () => reject(new Error('Diagram library unavailable'));
    script.onload = () => resolve(window.mermaid);
    document.head.append(script);
  }).then(engine => {
    engine.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'base', htmlLabels: false,
      themeVariables: { fontFamily: 'Inter, sans-serif', fontSize: '15px', lineColor: '#8493AC',
        edgeLabelBackground: '#E7ECFA', primaryTextColor: '#102342' },
      flowchart: { htmlLabels: false, curve: 'bumpX', nodeSpacing: 20, rankSpacing: 65 } });
    return engine;
  }).catch(error => { library = null; throw error; });
  return library;
}

export function drawJourney(container, journey) {
  const flow = container.querySelector('journey-flow');
  if (!flow) return;
  if (!customElements.get('journey-flow')) {
    customElements.define('journey-flow', class extends HTMLElement {
      disconnectedCallback() { this.observer?.disconnect(); }
    });
  }
  let previous;
  flow.observer = new ResizeObserver(async () => {
    const narrow = flow.clientWidth < 680;
    if (previous === narrow) return;
    previous = narrow;
    const id = `journey-${++sequence}`;
    flow.dataset.render = id;
    try {
      const engine = await loadMermaid();
      if (!flow.isConnected || flow.dataset.render !== id) return;
      const { svg } = await engine.render(id, diagram(journey, narrow));
      if (flow.isConnected && flow.dataset.render === id) flow.innerHTML = svg;
    } catch {
      if (flow.isConnected && flow.dataset.render === id) {
        document.getElementById(`d${id}`)?.remove();
        flow.nextElementSibling.open = true;
      }
    }
  });
  flow.observer.observe(flow);
}
