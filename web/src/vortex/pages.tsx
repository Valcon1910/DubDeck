import { useEffect, useRef, useState } from "react";
import { imageSrc, logoFor, safeUrl, useContent, type Content, type Game } from "./content";
import { Blocks, LinkButton, PictureButton, ResizeHandles } from "./Blocks";
import { Editable, useEdit } from "./editable";
import { UpdateLog } from "./UpdateLog";
import { isOwner, useVisitorEmail } from "./admins";
import { CHAT_ON, UnreadBadge, useChat } from "./chat/store";
import { HexdriftIcon } from "./HexdriftIcon";

export interface Welcome { name: string; avatar: string }

export function HomePage({ welcome }: { welcome?: Welcome }) {
  const c = useContent();
  const edit = useEdit();
  const s = c.sections;
  const unread = useChat()?.unread ?? 0;
  const tiles: { key: keyof Content["sections"]; href: string | null; external?: boolean; wide?: boolean }[] = [
    { key: "downloader", href: "#/downloader" },
    { key: "games", href: "#/games" },
    { key: "docs", href: null },
    { key: "slides", href: null },
    { key: "chat", href: CHAT_ON ? "#/chat" : null, wide: true },
    { key: "announcements", href: "#/announcements", wide: true },
  ];
  return (
    <section className="vx-page">
      {welcome && !edit && <WelcomeCard w={welcome} />}
      <header className="vx-page-head">
        <Editable as="h1" path="home.title" placeholder="Page title" />
        <Editable as="p" className="vx-muted" path="home.subtitle" placeholder="Subtitle" multiline />
      </header>
      <div className="vx-grid">
        {tiles.filter((t) => edit || s[t.key].visible).map((t) => {
          const body = (
            <>
              {t.key === "chat" && CHAT_ON && !edit && /coming soon/i.test(s.chat.label ?? "")
                ? <span className="vx-eyebrow">New</span>
                : <Editable as="span" className="vx-eyebrow" path={`sections.${t.key}.label`} placeholder="Label" />}
              <span className="vx-tile-title">
                <Editable as="strong" path={`sections.${t.key}.title`} placeholder="Title" />
                {t.key === "chat" && !edit && <UnreadBadge count={unread} label="unread messages" />}
              </span>
              <Editable as="span" className="vx-muted" path={`sections.${t.key}.description`} placeholder="Description" multiline />
              {edit && (
                <button type="button" className="vx-chip-btn" aria-pressed={s[t.key].visible}
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); edit.toggleSection(t.key); }}>
                  {s[t.key].visible ? "Shown" : "Hidden"}
                </button>
              )}
            </>
          );
          const cls = `vx-tile ${t.wide ? "vx-tile-wide" : ""} ${t.href ? "vx-tile-live" : ""} ${edit && !s[t.key].visible ? "vx-hidden-tile" : ""}`;
          return t.href && !edit
            ? <a key={t.key} className={cls} href={t.href} {...(t.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{body}</a>
            : <div key={t.key} className={cls} aria-disabled={t.href ? undefined : "true"}>{body}</div>;
        })}
      </div>
      {(edit || s.roblox.visible) && <RobloxCard />}
      <Blocks />
      <UpdateLogFor />
    </section>
  );
}

function UpdateLogFor() {
  const email = useVisitorEmail();
  return <UpdateLog owner={isOwner(email ?? "")} />;
}

/** The Roblox group: name on top, then the logo with the description at its right. */
function RobloxCard() {
  const r = useContent().sections.roblox;
  const edit = useEdit();
  const href = safeUrl(r.url ?? "");
  const logo = imageSrc(r.logo);
  const ref = useRef<HTMLDivElement>(null);
  const on = edit?.selected === "roblox";
  const style = { ["--w" as string]: `${r.width ?? 100}%`, ...(r.height ? { height: r.height } : {}) };
  const inner = (
    <>
      <Editable as="span" className="vx-eyebrow" path="sections.roblox.label" placeholder="Label" />
      <Editable as="h2" className="vx-roblox-name" path="sections.roblox.title" placeholder="Group name" />
      <div className="vx-roblox-row">
        {logo ? <img className="vx-roblox-logo" src={logo} alt="" width={96} height={96} referrerPolicy="no-referrer" /> : <span className="vx-roblox-logo" />}
        <Editable as="p" className="vx-muted" path="sections.roblox.description" placeholder="Description" multiline />
      </div>
    </>
  );
  return href && !edit
    ? <a className="vx-card vx-roblox" style={style} href={href} target="_blank" rel="noopener noreferrer">{inner}</a>
    : <div ref={ref} className={`vx-card vx-roblox ${edit ? "vx-block-editing" : ""} ${on ? "vx-block-on" : ""} ${edit && !r.visible ? "vx-hidden-tile" : ""}`}
        style={style} onClick={() => { if (edit && !on) edit.select("roblox"); }}>
        {inner}
        {edit && on && (
          <>
            <div className="vx-block-tools" onClick={(e) => e.stopPropagation()}>
              <div className="vx-block-bar" role="toolbar" aria-label="Roblox card tools">
                <PictureButton edit={edit} has={!!r.logo} onChange={(logo) => edit.setSection("roblox", { logo })} />
                <LinkButton label="Group link" value={r.url ?? ""} onChange={(url) => edit.setSection("roblox", { url })} />
                <button type="button" aria-label={r.visible ? "Hide on the site" : "Show on the site"} title={r.visible ? "Hide on the site" : "Show on the site"}
                  onClick={() => edit.toggleSection("roblox")}>{r.visible ? "👁" : "🚫"}</button>
              </div>
            </div>
            <ResizeHandles target={ref} width={r.width ?? 100} onChange={(p) => edit.setSection("roblox", p)} />
          </>
        )}
      </div>;
}

export function GamesPage() {
  const g = useContent().games;
  // Fetch Hexdrift quietly in the background, so it's saved for offline play.
  useEffect(() => {
    const idle = (window as { requestIdleCallback?: (f: () => void) => number }).requestIdleCallback ?? ((f: () => void) => setTimeout(f, 1500));
    idle(() => { void import("../hexdrift/Hexdrift").catch(() => undefined); });
  }, []);
  const edit = useEdit();
  const items = edit ? g.items : g.items.filter((x) => x.name.trim() && safeUrl(x.url));
  return (
    <section className="vx-page">
      <header className="vx-page-head">
        <Editable as="h1" path="games.title" placeholder="Page title" />
        <Editable as="p" className="vx-muted" path="games.intro" placeholder="Introduction (optional)" multiline />
      </header>
      <a className="vx-featured" href="#/hexdrift">
        <span className="vx-featured-art" aria-hidden="true"><HexdriftIcon /></span>
        <span className="vx-featured-text">
          <span className="vx-eyebrow">New</span>
          <strong>Hexdrift</strong>
          <span className="vx-muted vx-small">Time-trial racing built into Vortex. Five maps, medals, and it plays on phones, keyboards and gamepads.</span>
        </span>
        <span className="vx-featured-go">Play</span>
      </a>
      <Editable as="h2" className="vx-subtitle" path="games.subtitle" placeholder="Subtitle" />
      {items.length === 0 && !edit && <p className="vx-empty">{g.empty}</p>}
      {items.length === 0 && edit && (
        <p className="vx-empty"><Editable path="games.empty" placeholder="Text shown when there are no games" /></p>
      )}
      {(items.length > 0 || edit) && (
        <ul className="vx-games">
          {items.map((game, i) => (
            <li key={game.id} className={edit ? "vx-game-slot" : undefined}>
              {edit ? (
                <div className="vx-game vx-game-editing" role="button" tabIndex={0}
                  onClick={() => edit.editGame(game)} onKeyDown={(e) => { if (e.key === "Enter") edit.editGame(game); }}>
                  <GameCardBody game={game} />
                  <span className="vx-game-tools" onClick={(e) => e.stopPropagation()}>
                    <button type="button" aria-label="Move left" disabled={i === 0} onClick={() => edit.moveGame(game.id, -1)}>‹</button>
                    <button type="button" aria-label="Move right" disabled={i === items.length - 1} onClick={() => edit.moveGame(game.id, 1)}>›</button>
                    <button type="button" aria-label={`Remove ${game.name || "game"}`} className="danger"
                      onClick={() => { if (confirm(`Remove “${game.name || "this game"}”?`)) edit.removeGame(game.id); }}>✕</button>
                  </span>
                </div>
              ) : (
                <a className="vx-game" href={safeUrl(game.url)!} target="_blank" rel="noopener noreferrer">
                  <GameCardBody game={game} />
                </a>
              )}
            </li>
          ))}
          {edit && (
            <li>
              <button type="button" className="vx-game vx-game-add" onClick={() => edit.editGame(null)}>
                <span className="vx-logo vx-logo-add" style={{ width: 64, height: 64 }}>+</span>
                <strong>Add game</strong>
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

function GameCardBody({ game }: { game: Game }) {
  const url = safeUrl(game.url);
  return (
    <>
      <GameLogo game={game} />
      <span className="vx-game-text">
        <strong>{game.name || "Untitled game"}</strong>
        {game.description && <span className="vx-muted vx-small">{game.description}</span>}
        <span className="vx-game-host">{url ? new URL(url).hostname.replace(/^www\./, "") : "No link yet"}</span>
      </span>
    </>
  );
}

export function GameLogo({ game, size = 64 }: { game: Game; size?: number }) {
  const [broken, setBroken] = useState<string | null>(null);
  const src = logoFor(game);
  const initial = (game.name.trim()[0] ?? "?").toUpperCase();
  return (
    <span className="vx-logo" style={{ width: size, height: size }}>
      {src && broken !== src
        ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(src)} />
        : <span aria-hidden="true">{initial}</span>}
    </span>
  );
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 19 ? "Good afternoon" : "Good evening";
}

/** "Good morning, Valentino!" with the person's picture. */
function WelcomeCard({ w }: { w: Welcome }) {
  const first = w.name.split(/\s+/)[0];
  return (
    <section className="vx-welcome" aria-label="Welcome">
      <span className="vx-avatar vx-welcome-pic" aria-hidden="true">
        {w.avatar ? <img src={w.avatar} alt="" referrerPolicy="no-referrer" /> : first[0]?.toUpperCase()}
      </span>
      <div className="vx-welcome-text">
        <p className="vx-welcome-hi">{greeting()},</p>
        <h2>{w.name}! 👋</h2>
        <p className="vx-muted">Welcome back to Vortex. What are we doing today?</p>
      </div>
    </section>
  );
}

function Lost({ code, title, text, action }: { code: string; title: string; text: string; action: React.ReactNode }) {
  return (
    <section className="vx-lost">
      <div className="vx-lost-art" aria-hidden="true">
        <svg viewBox="0 0 200 200" width="200" height="200">
          <defs>
            <linearGradient id="lost-g" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="var(--vx-accent)" /><stop offset="1" stopColor="#06b6d4" />
            </linearGradient>
          </defs>
          <circle cx="100" cy="100" r="88" fill="url(#lost-g)" opacity="0.12" />
          <g className="vx-lost-spin" fill="none" stroke="url(#lost-g)" strokeWidth="8" strokeLinecap="round">
            <path d="M100 30a70 70 0 0 1 61 36" /><path d="M161 134a70 70 0 0 1-61 36" /><path d="M39 134a70 70 0 0 1 0-68" />
          </g>
          <text x="100" y="114" textAnchor="middle" fontSize="40" fontWeight="700" fill="url(#lost-g)" fontFamily="Space Grotesk Variable, system-ui">{code}</text>
        </svg>
      </div>
      <h1>{title}</h1>
      <p className="vx-muted">{text}</p>
      {action}
    </section>
  );
}

export function NotFound() {
  return (
    <Lost code="404" title="This page got lost in the vortex"
      text="The page you're looking for doesn't exist or was moved."
      action={<a className="vx-btn vx-btn-primary" href="/#/" onClick={() => { if (location.pathname !== "/") { location.href = "/#/"; } }}>Back to home</a>} />
  );
}

export function SignedOut({ onSignIn }: { onSignIn: () => void }) {
  return (
    <main className="vx-main">
      <Lost code="Bye" title="You're signed out"
        text="See you next time! Your settings are saved on this device for when you come back."
        action={<button type="button" className="vx-btn vx-btn-primary" onClick={onSignIn}>Sign in again</button>} />
    </main>
  );
}
