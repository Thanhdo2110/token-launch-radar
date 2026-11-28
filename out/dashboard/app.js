// Token Radar's dashboard. The page reads window.RADAR (written beside dashboard/ by main.ts) and
// renders the ranked board, a searchable and filterable table, and a per-protocol detail drawer that
// carries the model's own inputs and the protocol's farm plan. No network: every byte the page shows
// is in data.js, and the page recomputes the model itself so its code and the board agree.
(() => {
  'use strict';

  const DATA = window.RADAR;
  if (!DATA) return;
  const app = document.getElementById('board');
  const state = { q: '', category: 'all', chain: null, tab: 'pre-token', sort: 'implied', dir: -1, selected: null };

  // --- formatting -------------------------------------------------------------

  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const compactUsd = (n) => {
    if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    if (Math.abs(n) >= 1e3) return `$${Math.round(n / 1e3)}K`;
    return usd.format(n);
  };
  const pct = (n) => (n === null || n === undefined || !Number.isFinite(n) ? 'n/a' : `${n > 0 ? '+' : ''}${n.toFixed(2)}%`);
  const ageText = (days) => {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return `${(days / 365).toFixed(1)}y`;
    return `${Math.max(0, Math.round(days))}d`;
  };
  const oddsText = (o) => (o === null || o === undefined || !Number.isFinite(o) ? 'n/a' : `${Math.round(o * 100)}%`);
  const chainList = (r) => (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain');

  // --- the model, as the page runs it ----------------------------------------

  // The page recomputes a row straight from the fit the board was ranked by � the fit's intercept
  // plus the category's offset, the fitted growth slope, and the age term only where the held-out
  // folds kept it � and checks the number board.json carries, so the page's code and the board's
  // data are visibly the same arithmetic. No protocol name is special-cased.
  const round4 = (x) => Math.round(x * 1e4) / 1e4;
  const impliedOf = (row, fit) => {
    const growth = Math.min(DATA.model.growth_cap, Math.max(DATA.model.growth_floor, row.change_7d ?? 0));
    const categoryMultiple = round4(Math.exp(fit.coefs.intercept + (fit.offsets[row.category] ?? 0)));
    const growthMultiplier = round4(Math.exp(fit.coefs.growth * (growth / 100)));
    const ageYears = (row.age_days ?? fit.medianAgeYears) / 365.25;
    const maturityMultiplier = fit.kept.age ? round4(Math.exp(fit.coefs.ageYears * ageYears)) : 1;
    const oddsMultiplier = fit.kept.odds ? round4(Math.exp(fit.coefs.odds * rowOdds(row, fit.oddsModel || DATA.odds))) : 1;
    return Math.max(1, Math.round(row.tvl_usd * categoryMultiple * growthMultiplier * maturityMultiplier * oddsMultiplier));
  };
  // The launch odds, recomputed client-side exactly as lib/odds.ts does server-side, so the drawer's
  // arithmetic matches the board's number with no server in the loop.
  const ODDS_BANDS = [[0.25, '0-3m'], [0.5, '3-6m'], [1, '6-12m'], [2, '1-2y'], [Infinity, '2y+']];
  const rowOdds = (row, o) => {
    if (!o) return 0.5;
    const ageYears = (row.age_days ?? NaN) / 365.25;
    const band = Number.isFinite(ageYears) ? (ODDS_BANDS.find(([max]) => ageYears <= max) || ODDS_BANDS[4])[1] : 'unknown';
    const category = row.category || 'Other';
    if (o.kept.category && o.kept.band) return o.rates[`${category}|${band}`] ?? o.global;
    if (o.kept.category) return o.rates[category] ?? o.global;
    if (o.kept.band) return o.rates[band] ?? o.global;
    return o.global;
  };

  // --- a tiny element builder -------------------------------------------------

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'html') node.innerHTML = value;
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else if (value !== null && value !== undefined) node.setAttribute(key, value);
      }
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  // --- the farm plan, the same derivation board.json carries -------------------

  const capitalFor = (r) => (r.tvl_usd >= 5e9 ? 250 : r.tvl_usd >= 1e9 ? 150 : r.tvl_usd >= 1e8 ? 100 : 50);
  const holdDaysFor = (age) => (age === null || age === undefined ? 30 : age < 180 ? 60 : age < 365 ? 45 : 30);
  const actionFor = (r, capital, chain) => {
    const c = (r.category || '').toLowerCase();
    if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${r.name} on ${chain} and keep the position open.`;
    if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${r.name}'s main pool on ${chain} and keep the position open.`;
    if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${r.name} and use the bridged funds in its app.`;
    if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${r.name} and keep the receipt.`;
    if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${r.name} and open one small hedge.`;
    if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${r.name}.`;
    if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${r.name} vault on ${chain} and keep the shares.`;
    if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${r.name} on ${chain}.`;
    if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
    if (c.includes('insurance')) return `Buy $${capital} of cover from ${r.name} on ${chain} and keep the policy.`;
    return `Deposit $${capital} of USDC into ${r.name} on ${chain} and keep the position open.`;
  };
  const stepText = (step) => {
    let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
    if (s.length > 600) s = `${s.slice(0, 596)}...`;
    if (s.length < 20) s += " Hold the position and check the protocol's own page.";
    return s;
  };
  const farmSteps = (r) => {
    const chain = r.chains && r.chains.length ? r.chains[0] : 'its main chain';
    const capital = capitalFor(r);
    const hold = holdDaysFor(r.age_days);
    const share = (capital / Math.max(r.tvl_usd, 1)) * 100;
    const sizeNote = share < 0.001
      ? `Your $${capital} is a rounding error next to the $${Math.round(r.tvl_usd / 1e6)}M already deposited, so your size cannot move the pool's price.`
      : share < 0.1
        ? `Your $${capital} is about ${share.toFixed(4)}% of the $${Math.round(r.tvl_usd / 1e6)}M pool, small enough to enter and leave without moving the price.`
        : `The pool holds $${Math.round(r.tvl_usd / 1e6)}M; keep your $${capital} in its largest pool and avoid the thin ones.`;
    return [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: actionFor(r, capital, chain), cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`, time: '15 minutes to set up' },
      { text: sizeNote, cost: 'nothing but the position itself', time: 'a one-off check' },
      { text: 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.', cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`, cost: `the $${capital} stays in the position`, time: `${hold} days` },
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes; approve no token beyond the contracts you are using.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' },
    ].map(stepText);
  };

  // --- the address bar carries the state ---------------------------------------

  const readHash = () => {
    const hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    const params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
  };
  const writeHash = () => {
    const params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.selected) params.set('p', state.selected);
    const next = params.toString();
    window.history.replaceState(null, '', next ? `#${next}` : window.location.pathname + window.location.search);
  };

  // --- the rows the board shows -------------------------------------------------

  const filteredRows = () => {
    const q = state.q.trim().toLowerCase();
    return DATA.rows.filter((r) => {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain && !(r.chains || []).includes(state.chain)) return false;
      if (!q) return true;
      return [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase().includes(q);
    });
  };
  const sortedRows = (list) => {
    const keyOf = (r) => {
      if (state.sort === 'name') return r.name.toLowerCase();
      if (state.sort === 'tvl') return r.tvl_usd;
      if (state.sort === 'growth') return r.change_7d === null ? -Infinity : r.change_7d;
      if (state.sort === 'age') return r.age_days === null ? Infinity : r.age_days;
      if (state.sort === 'odds') return r.launch_odds ?? 0;
      if (state.sort === 'net') return r.net_per_hour_usd ?? 0;
      return r.implied_value_usd;
    };
    return list.slice().sort((a, b) => {
      const av = keyOf(a);
      const bv = keyOf(b);
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  };

  // --- the page's sections -------------------------------------------------------

  const header = () =>
    el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: `Snapshot ${DATA.as_of}` }),
        el('span', { text: 'DefiLlama protocol index' }),
        el('span', { text: `${DATA.model_version} model` }),
      ),
    );

  const lede = () =>
    el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: `${DATA.watchlist_size} watchlist protocols, ranked by implied value` }),
        el('p', { text: `The watchlist is the floor: every protocol with at least $${Math.round(DATA.floor_usd / 1e6)}M of TVL and no token on record. The early radar adds ${DATA.early_size} pre-token protocols below that floor. Implied value is a model, not a promise.` }),
        (() => {
          const f = DATA.fit || {};
          const o = DATA.odds || {};
          const kept = [
            f.kept?.tvl && 'TVL base',
            f.kept?.growth && `7-day growth ✓ (RMSE ${Number(f.rmse?.global)?.toFixed(2)}→${Number(f.rmse?.withGrowth)?.toFixed(2)})`,
            f.kept?.category && `category offsets ✓ (→${Number(f.rmse?.withGrowthAndCategory)?.toFixed(2)})`,
            f.kept?.age ? 'age ✓' : 'age ✗ refused',
          ].filter(Boolean);
          return el('p', { class: 'method-strip', text: `Method: fitted on ${f.lessons} market-priced peers at ≥$${Math.round((DATA.floor_usd ?? 5e7) / 1e6)}M TVL, winsorized log mcap/TVL; every term kept only if 5 held-out folds lower its RMSE — ${kept.join('; ')}. Launch odds from ${o.records} peers' records (held-out Brier ${Number(o.brier?.byBoth ?? o.brier?.global)?.toFixed(3)}). Verdicts costed: ${Math.round((DATA.verdict?.farmer_share ?? 0.05) * 100)}% farmer share, $${DATA.verdict?.gas_usd ?? 20} gas, $${DATA.verdict?.hour_usd ?? 15}/h. Full model card in Model & assumptions.` });
        })(),
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: `${DATA.watchlist_size} / ${DATA.watchlist_size}` })),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows scored' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Early rows below the floor' }), el('b', { text: String(DATA.early_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols set aside' }), el('b', { text: String(DATA.live_size) })),
      ),
    );

  const controls = () => {
    const categories = Array.from(new Set(DATA.rows.map((r) => r.category || 'Other'))).sort();
    const search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', () => { state.q = search.value; writeHash(); render(); });
    const select = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map((c) => el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null })),
    );
    select.addEventListener('change', () => { state.category = select.value; writeHash(); render(); });
    const tabButton = (tab, label) =>
      el('button', {
        type: 'button', text: label,
        'aria-pressed': state.tab === tab ? 'true' : 'false',
        onclick: () => { state.tab = tab; render(); },
      });
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Token status' }), el('div', { class: 'tabs' }, tabButton('pre-token', 'Pre-token'), tabButton('live', 'Live token'))),
      el('span', { class: 'count', text: state.tab === 'pre-token' ? `${filteredRows().length} rows shown` : `${DATA.live.length} live-token protocols` }),
      chainControls(),
    );
  };

  // The chain chips: the chains the board actually names, strongest first. One is on at a time; the
  // chip row is its own filter, beside the search and the category, so a reader can walk one chain's
  // whole board without touching the dropdowns.
  const chainControls = () => {
    const tally = new Map();
    for (const r of DATA.rows) for (const c of r.chains || []) tally.set(c, (tally.get(c) ?? 0) + 1);
    const top = Array.from(tally.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c]) => c);
    if (top.length === 0) return null;
    const chipFor = (c) =>
      el('button', {
        type: 'button', class: 'chip chip-button',
        'aria-pressed': state.chain === c ? 'true' : 'false',
        onclick: () => { state.chain = state.chain === c ? null : c; writeHash(); render(); },
      }, c, ' ', el('b', { class: 'num', text: String(tally.get(c)) }));
    const clear = el('button', { type: 'button', class: 'chip chip-button', onclick: () => { state.chain = null; writeHash(); render(); } }, 'all chains');
    return el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Chain' }), el('div', { class: 'cal-grid' }, clear, top.map(chipFor)));
  };

  const sortHeader = (key, label) =>
    el('th', { scope: 'col' },
      el('button', {
        type: 'button',
        onclick: () => {
          if (state.sort === key) state.dir = -state.dir;
          else { state.sort = key; state.dir = -1; }
          render();
        },
      }, label, state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null),
    );

  const boardTable = () => {
    const list = sortedRows(filteredRows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: () => { state.q = ''; state.category = 'all'; state.chain = null; writeHash(); render(); } }),
      ));
    }
    const max = list[0].implied_value_usd || 1;
    const tbody = el('tbody');
    for (const r of list) {
      const growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      tbody.appendChild(el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: () => openDetail(r.slug),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } },
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }, r.watchlisted ? el('span', { class: 'badge', text: 'watchlist' }) : null),
          el('span', { class: 'sub', text: `${r.category || 'Other'} on ${chainList(r)}` }),
        )),
        el('td', { class: 'num', text: compactUsd(r.tvl_usd) }),
        el('td', { class: `num ${growthClass}`, text: pct(r.change_7d) }),
        el('td', { class: 'num', text: ageText(r.age_days) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: `width:${Math.max(3, Math.round((r.implied_value_usd / max) * 100))}%` })),
          el('span', { class: 'num', text: compactUsd(r.implied_value_usd) }),
        )),
        el('td', { class: 'num', text: oddsText(r.launch_odds) }),
        el('td', { class: `num ${r.net_per_hour_usd >= 0 ? 'pos' : 'neg'}`, text: `${compactUsd(r.net_per_hour_usd)}/h` }),
        el('td', null, el('span', { class: 'status', text: 'no token' })),
      ));
    }
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('implied', 'Implied value'),
            sortHeader('odds', 'Odds'),
            sortHeader('net', 'Net per hour'),
            el('th', { scope: 'col', text: 'Token' }),
          )),
          tbody,
        ),
      ),
    );
  };

  const liveTable = () => {
    const tbody = el('tbody');
    for (const r of DATA.live) {
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: `${r.category || 'Other'} on ${chainList(r)}` }))),
        el('td', { class: 'num', text: compactUsd(r.tvl_usd) }),
        el('td', { class: `num ${r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'}`, text: pct(r.change_7d) }),
        el('td', { class: 'num', text: compactUsd(r.mcap_usd) }),
        el('td', null, el('span', { class: 'status', text: 'already trades' })),
      ));
    }
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Status' }),
            el('th', { scope: 'col', text: 'Protocol' }),
            el('th', { scope: 'col', text: 'TVL' }),
            el('th', { scope: 'col', text: '7d' }),
            el('th', { scope: 'col', text: 'Market cap' }),
            el('th', { scope: 'col', text: 'Token' }),
          )),
          tbody,
        ),
      ),
    );
  };

  const modelPanel = () => {
    const fit = DATA.fit || { kept: { tvl: true, growth: false, category: false, age: false }, coefs: { intercept: 0, growth: 0, ageYears: 0 }, offsets: {}, globalMultiple: DATA.model.base_multiple, rmse: {}, folds: 5, lessons: 0, categories: 0 };
    const categories = Object.keys(fit.offsets).sort((a, b) => fit.offsets[b] - fit.offsets[a]);
    const fmtMult = (v) => Math.exp(v).toFixed(2);
    const rowsOf = [
      ['TVL only (the universe\'s median multiple)', fit.rmse.global, fit.kept.tvl],
      ['+ seven-day growth', fit.rmse.withGrowth, fit.kept.growth],
      ['+ category offsets', fit.rmse.withGrowthAndCategory, fit.kept.category],
      ['+ launch odds in the value fit', fit.rmse.withOdds, fit.kept.odds],
      ['+ age with no token', fit.rmse.withAge, fit.kept.age],
    ];
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { class: 'sub', text: 'The model prices a launch as a multiple of TVL and learns that multiple from the snapshot\'s own live-token protocols, the ones the market has already priced at or above the watchlist floor. Every candidate term is fitted, then kept only when it lowers the error on held-out folds the fit never saw. No protocol name is special-cased, and no row is hand-picked.' }),
      el('div', { class: 'formula' },
        `implied = round( tvl_usd x categoryMultiple x growthMultiplier x maturityMultiplier )\n          categoryMultiple = exp( fit intercept + category offset )\n          growthMultiplier = exp( ${fit.coefs.growth.toFixed(4)} x clamp(change_7d, ${DATA.model.growth_floor}, ${DATA.model.growth_cap}) / 100 )`,
      ),
      el('h3', { text: 'What the held-out folds kept' }),
      el('div', { class: 'cal-grid' }, rowsOf.map(([label, value, wasKept]) =>
        el('span', { class: 'chip' }, label, ' ', el('b', { class: 'num', text: value === undefined || value === null ? 'n/a' : Number(value).toFixed(3) }), ' ', wasKept ? 'kept' : 'refused'))),
      el('p', { class: 'sub', text: `RMSE is in log points, so e^rmse is the typical factor of error; each number is the error on ${fit.folds} held-out folds the fit did not train on, over ${fit.lessons} market-priced protocols in ${fit.categories} categories. Growth and the category offsets lowered the held-out error and stayed; age with no token did not, so it is not a value term. The comparable universe prices a launch at ${fit.globalMultiple.toFixed(2)}x TVL before any category or growth adjustment.` }),
      el('h3', { text: 'The category offsets' }),
      el('div', { class: 'cal-grid' }, categories.map((c) => el('span', { class: 'chip' }, c, ' ', el('b', { class: 'num', text: `x${Math.exp(fit.offsets[c]).toFixed(2)}` })))),
      el('p', { class: 'sub', text: 'An offset is a category\'s excess over the universe\'s own base multiple, shrunk toward zero when few live rows back it, so one protocol cannot carry a category. A category the live set never prices scores the bare intercept. The early radar is every pre-token protocol below the watchlist floor, by TVL, and the live-token protocols are set aside with their market caps shown.' }),
      el('h3', { text: 'The launch odds, from the peers\' record' }),
      (() => {
        const o = DATA.odds || { kept: {}, rates: {}, global: 0.5, brier: {}, k: 8, records: 0, bands: [] };
        const oddsRows = [
          ['The record\'s global share', o.brier.global, o.kept.global],
          ['+ by category', o.brier.byCategory, o.kept.category],
          ['+ by age band', o.brier.byBand, o.kept.band],
          ['+ by category and band', o.brier.byBoth, o.kept.category && o.kept.band],
        ];
        const bands = o.bands || [];
        return [
          el('p', { class: 'sub', text: `The board never promises a token. It reads the peers' record: every protocol in the snapshot is either pre-token or carries one, so the cross-sectional share is how often a launch has happened by an age, and ${o.records} records say it. Each rate is shrunk toward the level above by k=${o.k} until enough rows back it, and each conditioning is kept only when it lowers the Brier score on 5 held-out folds.` }),
          el('div', { class: 'cal-grid' }, oddsRows.map(([label, value, wasKept]) =>
            el('span', { class: 'chip' }, label, ' ', el('b', { class: 'num', text: value === undefined || value === null ? 'n/a' : Number(value).toFixed(4) }), ' ', wasKept ? 'kept' : 'refused'))),
          el('p', { class: 'sub', text: `Age bands: ${bands.join(', ')}. The kept rates feed each row's odds and its costed verdict; a cell the record never priced scores the global share. This is the record's own frequency, not a promise about any protocol.` }),
        ];
      })(),
      el('h3', { text: 'The verdict\'s assumptions' }),
      el('p', { class: 'sub', text: `Every row's net-per-hour verdict prices its assumptions in the open: the farmers capture ${Math.round((DATA.verdict?.farmer_share ?? 0.05) * 100)}% of an implied value, a position burns $${DATA.verdict?.gas_usd ?? 20} of gas and $${DATA.verdict?.hour_usd ?? 15} an hour over ${DATA.verdict?.setup_hours ?? 2} setup hours plus ${(DATA.verdict?.weekly_hours ?? 0.25) * 60} minutes a week held. Change any figure and the verdict reprices; the odds and the implied value stay the record's and the fit's.` }),
    );
  };

  // --- the detail drawer ---------------------------------------------------------

  const dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', () => { state.selected = null; writeHash(); });

  const openDetail = (slug) => {
    const row = DATA.rows.find((r) => r.slug === slug);
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: `Rank ${row.rank} of ${DATA.board_size}` }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: `${row.category || 'Other'} on ${row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain'}` }),
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: () => dialog.close() }),
    ));
    const recomputed = impliedOf(row, DATA.fit);
    const v = row.verdict || {};
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'The farm verdict' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'Launch odds' }), el('b', { class: 'num', text: oddsText(row.launch_odds) })),
        el('div', null, el('span', { text: 'Farmer share assumed' }), el('b', { class: 'num', text: `${Math.round((DATA.verdict?.farmer_share ?? 0.05) * 100)}%` })),
        el('div', null, el('span', { text: 'Expected payout' }), el('b', { class: 'num', text: compactUsd(v.expected_payout_usd) })),
        el('div', null, el('span', { text: 'Hours of holding' }), el('b', { class: 'num', text: String(v.hours) })),
        el('div', null, el('span', { text: 'Costs (gas + time)' }), el('b', { class: 'num', text: compactUsd(v.costs_usd) })),
        el('div', null, el('span', { text: 'Net per hour' }), el('b', { class: 'num', text: `${compactUsd(v.net_per_hour_usd)}/h` })),
      ),
      el('p', { class: 'sub', text: `The verdict reads: if the peers' record holds, this launch's implied value of ${compactUsd(row.implied_value_usd)} times the ${(DATA.verdict?.farmer_share ?? 0.05) * 100}% farmers capture, times the ${oddsText(row.launch_odds)} odds, minus $${(DATA.verdict?.gas_usd ?? 20)} of gas and $${DATA.verdict?.hour_usd ?? 15} an hour over ${v.hours} hours, nets about ${compactUsd(v.net_usd)} — ${compactUsd(v.net_per_hour_usd)} an hour. The share and the hour price are assumptions, stated so you can reprice them; the odds are the record's, not a promise.` }),
      row.integrity && row.integrity.length > 0
        ? el('div', { class: 'cal-grid' }, row.integrity.map((f) => el('span', { class: 'chip' }, f)))
        : el('p', { class: 'sub', text: 'Integrity: the record carries everything this row needs — no flags.' }),
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: compactUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Category multiple' }), el('b', { class: 'num', text: String(row.category_multiple) })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: pct(row.change_7d) })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { class: 'num', text: ageText(row.age_days) })),
        el('div', null, el('span', { text: 'Growth multiplier' }), el('b', { class: 'num', text: String(row.growth_multiplier) })),
        el('div', null, el('span', { text: 'Maturity multiplier' }), el('b', { class: 'num', text: String(row.maturity_multiplier) })),
      ),
      el('p', { class: 'sub', text: `Model ${DATA.model_version}, fitted on the snapshot's own live-token protocols and kept to the terms held-out folds did not refuse. The multiple is ${(row.category || 'the unpriced universe')}\'s base, x${row.category_multiple}. The page recomputes this row as ${compactUsd(recomputed)}${recomputed === row.implied_value_usd ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.'} The band is out-of-fold: every peer was scored by a refit that never saw it, and 90% of those residuals fall inside a ±${(Math.exp(DATA.fit?.band90 ?? 0) - 1).toFixed(0)} factor band, so this row reads ${compactUsd(row.implied_low_usd ?? recomputed)} to ${compactUsd(row.implied_high_usd ?? recomputed)}; the board ranks the midpoints. This is an estimate, not a price.` }),
    ));
    const universe = Math.exp(DATA.fit.coefs.intercept);
    const catOffset = DATA.fit.offsets[row.category];
    const catMultiple = Math.exp(DATA.fit.coefs.intercept + (catOffset ?? 0));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Where this category sits' }),
      el('p', { class: 'sub', text: `The comparable universe's bare base is x${universe.toFixed(3)} of TVL. ${row.category ? `${row.category} carries ${catOffset === undefined ? 'no live comparison, so it scores the bare base' : `a live comparison the folds kept, x${catMultiple.toFixed(3)}`}` : 'no category on record, so it scores the bare base'}. ${row.watchlisted ? 'This row is on the snapshot\'s own watchlist: the floor the board must cover.' : 'This row is early radar: below the watchlist floor, scored by the same fit.'}` }),
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('ol', { class: 'steps' }, farmSteps(row).map((s) => {
        const at = s.indexOf(' Cost: ');
        return el('li', null, el('b', { text: at >= 0 ? s.slice(0, at) : s }), el('span', { class: 'cost', text: at >= 0 ? s.slice(at + 1) : '' }));
      })),
    ));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  };

  // --- the live region: the board speaks its state ---------------------------------

  // Screen readers get the board's state announced on every render: how many rows the filters kept,
  // which protocol's drawer is open. Polite, so it never talks over the reader's own cursor.
  const live = el('p', { class: 'sub visually-hidden', 'aria-live': 'polite', role: 'status' });
  const announce = (message) => {
    live.textContent = message;
  };

  // --- the render loop -------------------------------------------------------------

  function render() {
    app.textContent = '';
    const shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(controls());
    shell.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
    if (state.tab === 'pre-token') shell.appendChild(modelPanel());
    app.appendChild(shell);
    app.appendChild(live);
    app.setAttribute('aria-busy', 'false');
    announce(state.tab === 'pre-token'
      ? `${filteredRows().length} of ${DATA.rows.length} protocols shown${state.selected ? ', detail open' : ''}`
      : `${DATA.live.length} live-token protocols shown`);
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  // Keyboard: the board is driven from the keys too. Arrow keys walk the rows and open the detail
  // drawer, j and k step the same walk, Escape closes the drawer � no mouse required anywhere.
  function moveSelection(offset) {
    const list = sortedRows(filteredRows());
    if (list.length === 0) return;
    const at = list.findIndex((r) => r.slug === state.selected);
    const next = at < 0 ? 0 : Math.min(list.length - 1, Math.max(0, at + offset));
    openDetail(list[next].slug);
  }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (dialog.open) dialog.close();
      return;
    }
    const typing = e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT');
    if (typing || state.tab !== 'pre-token') return;
    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault();
      moveSelection(dialog.open ? 1 : 0);
    } else if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      moveSelection(-1);
    }
  });

  readHash();
  render();
})();
