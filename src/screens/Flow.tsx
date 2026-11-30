import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, type FlowData } from "../api";
import { useApp } from "../context";
import { compact, money, ticker, timeHM } from "../format";
import { AssetIcon, Card, ErrorNote, Segmented, Spinner } from "../components/ui";
import { fit, useDesktop, useViewportHeight } from "../hooks";

const COLS = 72;
const ROWS = 34;
const POLL = 3000;
const DEFAULT_PAIRS = ["BTC-USD", "ETH-USD", "SOL-USD", "XMR-USD"];

type Snap = { t: number; mid: number; levels: [number, number][] };

function Heatmap({ snaps, walls, height = 260 }: { snaps: Snap[]; walls: FlowData["walls"]; height?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(320);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    if (wrap.current) ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  const H = height, axisW = 44, padB = 18;

  useEffect(() => {
    const cv = ref.current;
    if (!cv || !snaps.length) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = H * dpr;
    const ctx = cv.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, H);
    const last = snaps[snaps.length - 1];
    const span = last.mid * 0.012;
    const lo = last.mid - span, hi = last.mid + span;
    const plotW = w - axisW, plotH = H - padB;
    const cw = plotW / COLS, rh = plotH / ROWS;
    const y = (p: number) => (1 - (p - lo) / (hi - lo)) * plotH;

    // Bucket each snapshot's book into price rows.
    const grid = snaps.map((s) => {
      const row = new Array(ROWS).fill(0);
      for (const [p, v] of s.levels) {
        const r = Math.floor(((hi - p) / (hi - lo)) * ROWS);
        if (r >= 0 && r < ROWS) row[r] += v * p;
      }
      return row;
    });
    const max = Math.max(1, ...grid.flat());
    const offset = COLS - grid.length;
    grid.forEach((row, ci) => row.forEach((v, ri) => {
      const a = Math.sqrt(v / max);
      ctx.fillStyle = `rgba(255,255,255,${0.04 + a * 0.85})`;
      ctx.fillRect((ci + offset) * cw + 0.75, ri * rh + 0.75, cw - 1.5, rh - 1.5);
    }));

    // Mid-price line.
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.8; ctx.lineJoin = "round";
    ctx.beginPath();
    snaps.forEach((s, i) => {
      const x = (i + offset + 0.5) * cw;
      i ? ctx.lineTo(x, y(s.mid)) : ctx.moveTo(x, y(s.mid));
    });
    ctx.stroke();

    // Axis + wall labels.
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#8e8e93";
    for (let i = 0; i <= 4; i++) {
      const p = hi - ((hi - lo) * i) / 4;
      ctx.fillText(p.toFixed(p > 1000 ? 0 : 2), plotW + 6, Math.min(plotH - 2, Math.max(10, y(p) + 3)));
    }
    ctx.fillStyle = "#e5e5ea";
    walls.slice(0, 2).forEach((wl) => {
      const yy = y(wl.p);
      if (yy > 8 && yy < plotH - 4) {
        const label = `${wl.p.toFixed(wl.p > 1000 ? 0 : 2)} ${wl.side} wall`;
        const tw = ctx.measureText(label).width + 8;
        ctx.fillStyle = "rgba(0,0,0,.75)"; ctx.fillRect(plotW - tw - 6, yy - 8, tw, 14);
        ctx.fillStyle = "#e5e5ea"; ctx.fillText(label, plotW - tw - 2, yy + 3);
      }
    });
    ctx.fillStyle = "#8e8e93";
    const first = snaps[0].t;
    ctx.fillText(timeHM(first), offset * cw + 2, H - 4);
    ctx.fillText(timeHM(last.t), plotW - 30, H - 4);
  }, [snaps, walls, w]);

  return <div ref={wrap} className="heatmap"><canvas ref={ref} style={{ width: w, height: H }} /></div>;
}

export function Flow({ initial }: { initial?: string }) {
  const desktop = useDesktop();
  const vh = useViewportHeight();
  const { navigate } = useApp();
  const [pairs, setPairs] = useState<string[]>(DEFAULT_PAIRS);
  const symbol = initial && /-USD$/.test(initial) ? initial : pairs[0];
  const [view, setView] = useState<"heatmap" | "tape">("heatmap");
  const [data, setData] = useState<FlowData | null>(null);
  const [snaps, setSnaps] = useState<Snap[]>([]);
  const [err, setErr] = useState<unknown>(null);

  useEffect(() => {
    api.markets().then((m) => {
      const crypto = m.quotes.filter((q) => q.type === "crypto" && q.symbol.endsWith("-USD")).map((q) => q.symbol);
      if (crypto.length) setPairs([...new Set([...m.held.filter((s) => crypto.includes(s)), ...crypto])]);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    let live = true;
    setData(null); setSnaps([]); setErr(null);
    const tick = async () => {
      try {
        const d = await api.flow(symbol);
        if (!live) return;
        setData(d);
        setErr(null);
        const snap: Snap = { t: d.time, mid: d.mid, levels: [...d.bids, ...d.asks] };
        setSnaps((s) => (s.length ? [...s, snap] : Array.from({ length: COLS }, (_, i) => ({ ...snap, t: d.time - (COLS - i) * POLL }))).slice(-COLS));
      } catch (e) { if (live) setErr(e); }
    };
    tick();
    const id = setInterval(() => !document.hidden && tick(), POLL);
    return () => { live = false; clearInterval(id); };
  }, [symbol]);

  const buyPct = useMemo(() => (data ? data.buyCount / Math.max(1, data.buyCount + data.sellCount) : 0.5), [data]);

  return (
    <div className="page flow">
      <header className="page-head">
        <div className="pair-pick">
          <AssetIcon symbol={symbol} size={26} />
          <select value={symbol} onChange={(e) => navigate(`flow/${encodeURIComponent(e.target.value)}`)} aria-label="Pair">
            {pairs.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
        {data && <span className="mono">{money(data.mid, "USD")}</span>}
      </header>
      <Segmented value={view} onChange={setView} options={[{ value: "heatmap", label: "Heatmap" }, { value: "tape", label: "Tape" }]} />
      <ErrorNote error={err} />
      {!data ? <div className="center pad">{!err && <Spinner />}</div> : (
        <div className="two-col">
          <div>
            <div className="stat-strip">
              <div><span className="label">NET DELTA</span><b className={data.netDelta >= 0 ? "up" : "down"}>{data.netDelta >= 0 ? "+" : ""}{compact(data.netDelta)}</b></div>
              <div><span className="label">BUY / SELL</span><b>{data.buyCount} / {data.sellCount}</b><span className="meter tiny"><i style={{ width: `${buyPct * 100}%` }} /></span></div>
              <div><span className="label">WALLS</span><b>{data.walls.length} zones</b></div>
            </div>
            {view === "heatmap" ? (
              <Card className="flush-chart" title={`LIQUIDITY · ${ticker(symbol)}`} action={<span className="heat-legend">Low <i /> High</span>}>
                <Heatmap snaps={snaps} walls={data.walls} height={desktop ? fit(vh - 330, 260, 600) : 260} />
              </Card>
            ) : (
              <Card title="TAPE">
                <ul className="tape">
                  {data.tape.map((t, i) => (
                    <li key={i} className={t.side}><span>{timeHM(t.t)}</span><span>{t.side === "buy" ? "Buy" : "Sell"}</span><span className="mono">{t.p.toFixed(t.p > 1000 ? 1 : 3)}</span><span className="mono">{t.v.toFixed(4)}</span></li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
          <Card title="LARGEST PRINTS">
            <ul className="prints">
              {data.largest.map((t, i) => {
                const notional = t.p * t.v;
                const w = notional / Math.max(1, data.largest[0].p * data.largest[0].v);
                return (
                  <li key={i}>
                    <span className="muted mono">{timeHM(t.t)}</span>
                    <span className={`tx-pill tx-${t.side}`}>{t.side === "buy" ? "Buy" : "Sell"}</span>
                    <span className={`bars ${t.side}`}><i style={{ width: `${Math.max(6, w * 100)}%` }} /></span>
                    <span className="print-val"><b>{compact(notional, "USD")}</b><small>@{t.p.toFixed(t.p > 1000 ? 0 : 2)}</small></span>
                  </li>
                );
              })}
            </ul>
            <p className="hint">Live order book from Kraken, refreshed every 3s. Heatmap shows resting liquidity; the line is the mid price.</p>
          </Card>
        </div>
      )}
    </div>
  );
}
