import { useMemo } from "react";

// Holiday season window used when a poll's effects are set to "auto":
// December 1 through January 7 (local date).
export function isHolidaySeason(date = new Date()) {
  const m = date.getMonth(); // 0 = Jan, 11 = Dec
  const d = date.getDate();
  return m === 11 || (m === 0 && d <= 7);
}

// mode: "auto" (holiday season only) | "on" (always) | "off"
export function shouldShowHolidayEffects(mode) {
  if (mode === "on") return true;
  if (mode === "off") return false;
  return isHolidaySeason();
}

const BURST_COLORS = ["#FFD24A", "#FF5A5F", "#A7D344", "#5AC8FA", "#FF9F1C", "#E879F9"];

const STYLE = `
@keyframes agcSnowFall {
  0%   { transform: translate3d(0, -12px, 0) rotate(0deg); opacity: 0; }
  10%  { opacity: var(--o, .9); }
  100% { transform: translate3d(var(--drift, 0px), var(--fall, 520px), 0) rotate(360deg); opacity: 0; }
}
@keyframes agcBurstRay {
  0%   { transform: rotate(var(--a)) translateY(0) scaleY(.2); opacity: 0; }
  8%   { opacity: 1; }
  55%  { transform: rotate(var(--a)) translateY(calc(var(--r) * -1)) scaleY(1); opacity: 1; }
  100% { transform: rotate(var(--a)) translateY(calc(var(--r) * -1.15)) scaleY(.4); opacity: 0; }
}
@keyframes agcBurstFlash {
  0%, 100% { transform: scale(.2); opacity: 0; }
  6%       { transform: scale(1); opacity: .9; }
  30%      { transform: scale(1.6); opacity: 0; }
}
@keyframes agcRocket {
  0%   { transform: translateY(var(--rise, 160px)); opacity: 0; }
  10%  { opacity: 1; }
  100% { transform: translateY(0); opacity: 0; }
}
.agc-snowflake {
  position: absolute; top: -12px; color: #fff; line-height: 1; user-select: none;
  text-shadow: 0 0 4px rgba(11, 62, 175, .55);
  animation-name: agcSnowFall; animation-timing-function: linear; animation-iteration-count: infinite;
}
.agc-burst { position: absolute; width: 0; height: 0; }
.agc-burst-cycle { animation-iteration-count: infinite; animation-fill-mode: both; }
.agc-burst-ray {
  position: absolute; left: -1.5px; top: 0; width: 3px; height: 14px; border-radius: 3px;
  transform-origin: 50% 0; animation-name: agcBurstRay; animation-timing-function: cubic-bezier(.2,.7,.3,1);
}
.agc-burst-flash {
  position: absolute; left: -10px; top: -10px; width: 20px; height: 20px; border-radius: 9999px;
  background: radial-gradient(circle, #fff 0%, rgba(255,255,255,0) 70%);
  animation-name: agcBurstFlash; animation-timing-function: ease-out;
}
.agc-rocket {
  position: absolute; left: -1px; top: 0; width: 2px; height: 18px; border-radius: 2px;
  background: linear-gradient(to top, rgba(255,210,74,0), #FFD24A);
  animation-name: agcRocket; animation-timing-function: ease-in;
}
@media (prefers-reduced-motion: reduce) {
  .agc-snowflake, .agc-burst-ray, .agc-burst-flash, .agc-rocket { animation: none !important; display: none; }
}
`;

/** Falling snow — sits above the content but never blocks clicks. */
export function HolidaySnow({ count = 36 }) {
  const flakes = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        id: i,
        left: `${(i * 37 + 11) % 100}%`,
        size: 8 + ((i * 7) % 10),
        delay: `${-((i * 0.61) % 9).toFixed(2)}s`,
        duration: `${7 + ((i * 1.3) % 6).toFixed(2)}s`,
        drift: `${((i % 5) - 2) * 18}px`,
        opacity: 0.55 + ((i * 13) % 40) / 100,
        char: i % 3 === 0 ? "❅" : i % 3 === 1 ? "❆" : "•",
      })),
    [count]
  );
  return (
    <div className="pointer-events-none absolute inset-0 z-[15] overflow-hidden" aria-hidden>
      <style>{STYLE}</style>
      {flakes.map((f) => (
        <span
          key={f.id}
          className="agc-snowflake"
          style={{
            left: f.left,
            fontSize: f.size,
            animationDelay: f.delay,
            animationDuration: f.duration,
            ["--drift"]: f.drift,
            ["--o"]: f.opacity,
            ["--fall"]: "110vh",
          }}
        >
          {f.char}
        </span>
      ))}
    </div>
  );
}

/** Firework bursts — drawn behind the text so it stays readable. */
export function HolidayFireworks({ bursts = 6 }) {
  const items = useMemo(() => {
    const spots = [
      [12, 22], [86, 18], [72, 62], [24, 70], [50, 12], [92, 78], [8, 48], [60, 36],
    ];
    return Array.from({ length: bursts }, (_, i) => {
      const [x, y] = spots[i % spots.length];
      const color = BURST_COLORS[i % BURST_COLORS.length];
      const color2 = BURST_COLORS[(i + 2) % BURST_COLORS.length];
      const rays = 14;
      return {
        id: i,
        x,
        y,
        color,
        color2,
        rays,
        radius: 34 + (i % 3) * 10,
        cycle: 3.4 + (i % 3) * 0.6, // seconds per loop
        delay: i * 0.75,
      };
    });
  }, [bursts]);

  return (
    <div className="pointer-events-none absolute inset-0 z-[5] overflow-hidden" aria-hidden>
      <style>{STYLE}</style>
      {items.map((b) => (
        <div key={b.id} className="agc-burst" style={{ left: `${b.x}%`, top: `${b.y}%` }}>
          <span
            className="agc-rocket agc-burst-cycle"
            style={{ animationDuration: `${b.cycle}s`, animationDelay: `${b.delay - 0.5}s`, ["--rise"]: "140px" }}
          />
          <span
            className="agc-burst-flash agc-burst-cycle"
            style={{ animationDuration: `${b.cycle}s`, animationDelay: `${b.delay}s` }}
          />
          {Array.from({ length: b.rays }, (_, r) => (
            <span
              key={r}
              className="agc-burst-ray agc-burst-cycle"
              style={{
                background: `linear-gradient(to top, ${r % 2 ? b.color : b.color2}, rgba(255,255,255,0))`,
                boxShadow: `0 0 6px ${r % 2 ? b.color : b.color2}`,
                animationDuration: `${b.cycle}s`,
                animationDelay: `${b.delay}s`,
                ["--a"]: `${(360 / b.rays) * r}deg`,
                ["--r"]: `${b.radius}px`,
              }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
