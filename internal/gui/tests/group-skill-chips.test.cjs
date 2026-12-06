// Run with Node's test runner and Playwright on the module path; see README.md.
// A repository's skills are given to an agent, or taken from it, at once
// from its group's heading (#787, mintonight: 我记得昨天还能直接一次性开关
// 一个作者的所有技能包): each agent's chip there is lit when it has all of
// them, half lit when it has some, and a click gives it every one or takes
// them all; All does it for every agent. A click doesn't fold the group.
// English and Chinese; the API is faked here.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { chromium, webkit } = require("playwright");

const assets = path.resolve(__dirname, "../assets");
const HOME = "/Users/me";
const agent = (id, name, icon) => ({ id, name, icon, skills: `${HOME}/.${id}/skills`, mcp: `${HOME}/.${id}/mcp.json` });
const gh = (repo, name, agents) => ({ name, kind: "github", source: `https://github.com/${repo}/tree/main/skills/${name}`, description: "d", agents });

function server(lang, state, posts) {
  return async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const json = (data) => route.fulfill({ json: data });
    if (url.pathname === "/boot.js") return route.fulfill({ contentType: "text/javascript", body: `window.bootPrefs = {lang:"${lang}",theme:"light",web:true};` });
    if (url.pathname === "/wails/runtime.js") return route.fulfill({ contentType: "text/javascript", body: "export const Window = {};" });
    if (url.pathname === "/api/state") return json({ agents: [], profiles: [], settings: { lang, theme: "light", agentsHidden: state.hidden || [] } });
    if (url.pathname === "/api/library") return json(state.lib);
    if (url.pathname === "/api/library/skills/agents-some") {
      const b = req.postDataJSON();
      posts.push(b);
      for (const s of state.lib.skills) {
        if (!b.names.includes(s.name)) continue;
        const kept = s.agents.filter((a) => !b.agents.includes(a));
        s.agents = (b.on ? [...kept, ...b.agents] : kept).sort();
      }
      return json({ ...state.lib, result: { changed: b.agents } });
    }
    // one item's own list, as a row's chips write it
    if (url.pathname === "/api/library/skills/agents") {
      const b = req.postDataJSON();
      posts.push(b);
      state.lib.skills.find((s) => s.name === b.name).agents = [...b.agents].sort();
      return json({ ...state.lib, result: { changed: [] } });
    }
    if (url.pathname === "/api/providers") return json({ providers: [], presets: [], excluded: [], gateway: { running: true, window: true }, plugins: [] });
    if (url.pathname === "/api/groups") return json({ groups: [], pools: [] });
    if (url.pathname === "/api/usage/quotas") return json([]);
    if (url.pathname.startsWith("/api/")) return json({});
    if (url.host !== "magpie.test") return route.fulfill({ status: 404, body: "" });
    const file = path.join(assets, url.pathname === "/" ? "index.html" : url.pathname);
    const contentType = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" }[path.extname(file)];
    try { await route.fulfill({ body: await fs.readFile(file), contentType }); } catch { await route.fulfill({ status: 404, body: "" }); }
  };
}

const L = {
  en: { on: "acme/kit's skills are on for Codex", off: "acme/kit's skills are off for Claude Code", all: "acme/kit's skills are on for Claude Code", some: "Codex has 1 of them — click to give it the rest" },
  zh: { on: "已为 Codex 启用 acme/kit 的全部技能", off: "已从 Claude Code 中关闭 acme/kit 的全部技能", all: "已为 Claude Code 启用 acme/kit 的全部技能", some: "Codex 已有其中 1 个，点击补齐其余的" },
};

for (const engine of (process.env.BROWSER ? [process.env.BROWSER] : ["chromium", "webkit"])) {
  test(engine + ": a repository's skills on or off for an agent at once", async (t) => {
    assert(["chromium", "webkit"].includes(engine), "BROWSER must be chromium or webkit");
    const browser = await (engine === "webkit" ? webkit.launch() : chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chromium" }));
    t.after(() => browser.close());
    for (const lang of ["en", "zh"]) {
      await t.test(lang, async () => {
        const w = L[lang];
        const state = {
          lib: {
            dir: `${HOME}/.magpie/library`, backups: `${HOME}/.magpie/backups`, home: HOME,
            agents: [agent("claude", "Claude Code", "claudecode-color"), agent("codex", "Codex", "openai")],
            instructions: { agents: [], sets: [] }, servers: [], foundServers: [], projects: [], foundSkills: [], problems: [],
            skills: [gh("acme/kit", "mango", ["claude", "codex"]), gh("acme/kit", "cherry", ["claude"]), gh("zed/tools", "pear", [])],
          },
        };
        const posts = [];
        const ctx = await browser.newContext({ viewport: { width: 980, height: 760 }, reducedMotion: "reduce" });
        await ctx.addInitScript(() => { try { localStorage.setItem("magpie.libTab", "skills"); } catch {} });
        const page = await ctx.newPage();
        page.setDefaultTimeout(5000);
        page.setDefaultNavigationTimeout(60000);
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.route("**/*", server(lang, state, posts));
        await page.goto("http://magpie.test/");
        await page.locator('button[data-view="library"]').click();
        const head = page.locator("#view-library .lib-grouphead").filter({ has: page.locator(".name", { hasText: /^acme\/kit$/ }) });
        await head.waitFor();
        const open = () => head.evaluate((h) => h.classList.contains("open"));
        const folded = await open();
        const chip = (id) => head.locator(`.lib-groupchips .lib-ag[data-agent="${id}"]`);
        const lit = (id) => chip(id).getAttribute("aria-pressed");
        const some = (id) => chip(id).evaluate((c) => c.classList.contains("some"));
        const agentsOf = (name) => state.lib.skills.find((s) => s.name === name).agents;

        // Claude Code has both, Codex one
        assert.equal(await lit("claude"), "true");
        assert.equal(await lit("codex"), "false");
        assert.equal(await some("codex"), true);
        assert.equal(await some("claude"), false);
        assert.equal(await chip("codex").getAttribute("title"), w.some);

        // Codex is given the rest; the group stays as it was
        await chip("codex").click();
        await page.locator("#status").filter({ hasText: w.on }).waitFor();
        assert.deepEqual(posts.shift(), { names: ["cherry", "mango"], agents: ["codex"], on: true });
        assert.deepEqual(agentsOf("cherry"), ["claude", "codex"]);
        assert.deepEqual(agentsOf("pear"), [], "another repository's skill is left alone");
        await page.waitForFunction(() => document.querySelector('#view-library .lib-grouphead .lib-groupchips .lib-ag[data-agent="codex"]')?.getAttribute("aria-pressed") === "true");
        assert.equal(await some("codex"), false);
        assert.equal(await open(), folded, "the click folded the group");
        assert.equal(await head.locator(".lib-groupchips .lib-ag.all").getAttribute("aria-pressed"), "true");

        // Claude Code's are taken away
        await chip("claude").click();
        await page.locator("#status").filter({ hasText: w.off }).waitFor();
        assert.deepEqual(posts.shift(), { names: ["cherry", "mango"], agents: ["claude"], on: false });
        assert.deepEqual(agentsOf("mango"), ["codex"]);
        await page.waitForFunction(() => document.querySelector('#view-library .lib-grouphead .lib-groupchips .lib-ag[data-agent="claude"]')?.getAttribute("aria-pressed") === "false");

        // All gives them back to every agent; a second click on All does
        // nothing, and Off takes them from every one
        await head.locator(".lib-groupchips .lib-ag.all").click();
        await page.locator("#status").filter({ hasText: w.all }).waitFor();
        assert.deepEqual(posts.shift(), { names: ["cherry", "mango"], agents: ["claude"], on: true });
        await page.waitForFunction(() => document.querySelector("#view-library .lib-grouphead .lib-groupchips .lib-ag.all")?.getAttribute("aria-pressed") === "true");
        await head.locator(".lib-groupchips .lib-ag.all").click();
        await page.waitForTimeout(250);
        assert.deepEqual(posts, [], "All lit again sends nothing");
        await head.locator(".lib-groupchips .lib-ag.off").click();
        await page.waitForFunction(() => document.querySelector("#view-library .lib-grouphead .lib-groupchips .lib-ag.off")?.getAttribute("aria-pressed") === "true");
        assert.deepEqual(posts.shift(), { names: ["cherry", "mango"], agents: ["claude", "codex"], on: false });
        assert.deepEqual(agentsOf("mango"), []);
        assert.equal(await open(), folded);
        assert.equal(await head.count(), 1);

        assert.deepEqual(errors, []);
        await ctx.close();
      });

      // A group of four where one agent has three and another two, and nobody
      // has all four: the heading's pill must read Manual, not Off, and Off
      // must take what each of them has, not only from a whole holder.
      await t.test(lang + ": a group partly on for everyone is Manual, and Off takes the partials", async () => {
        const state = {
          lib: {
            dir: `${HOME}/.magpie/library`, backups: `${HOME}/.magpie/backups`, home: HOME,
            agents: [agent("claude", "Claude Code", "claudecode-color"), agent("codex", "Codex", "openai")],
            instructions: { agents: [], sets: [] }, servers: [], foundServers: [], projects: [], foundSkills: [], problems: [],
            skills: [gh("acme/kit", "mango", ["claude", "codex"]), gh("acme/kit", "cherry", ["claude"]),
              gh("acme/kit", "peach", ["claude"]), gh("acme/kit", "plum", ["codex"]),
              // a second repository, so the first is given a heading of its own
              gh("zed/tools", "pear", [])],
          },
        };
        const posts = [];
        const ctx = await browser.newContext({ viewport: { width: 980, height: 760 }, reducedMotion: "reduce" });
        await ctx.addInitScript(() => { try { localStorage.setItem("magpie.libTab", "skills"); } catch {} });
        const page = await ctx.newPage();
        page.setDefaultTimeout(5000);
        page.setDefaultNavigationTimeout(60000);
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.route("**/*", server(lang, state, posts));
        await page.goto("http://magpie.test/");
        await page.locator('button[data-view="library"]').click();
        const head = page.locator("#view-library .lib-grouphead").filter({ has: page.locator(".name", { hasText: /^acme\/kit$/ }) });
        await head.waitFor();
        const mode = () => head.locator(".lib-groupchips .lib-ag.mode.on").getAttribute("data-mode");
        const agentsOf = (name) => state.lib.skills.find((s) => s.name === name).agents.slice().sort();

        // nobody holds all four, two agents hold some: a set picked by hand
        assert.equal(await mode(), "manual", "a group partly on for everyone must not read Off");
        assert.equal(await head.locator(".lib-groupchips .lib-ag.off").getAttribute("aria-pressed"), "false");

        // Off takes them from every agent that has any of them
        await head.locator(".lib-groupchips .lib-ag.off").click();
        await page.waitForFunction(() => document.querySelector("#view-library .lib-grouphead .lib-groupchips .lib-ag.off")?.getAttribute("aria-pressed") === "true");
        assert.deepEqual(posts.shift(), { names: ["cherry", "mango", "peach", "plum"], agents: ["claude", "codex"], on: false },
          "Off must take the partials from every agent that has any, not only from a whole holder");
        for (const n of ["mango", "cherry", "peach", "plum"]) assert.deepEqual(agentsOf(n), [], n);
        assert.equal(await mode(), "off");

        // Manual puts each item's own list back: Codex keeps plum and mango
        await head.locator(".lib-groupchips .lib-ag.manual").click();
        await page.waitForFunction(() => document.querySelector("#view-library .lib-grouphead .lib-groupchips .lib-ag.manual")?.getAttribute("aria-pressed") === "true");
        assert.deepEqual(agentsOf("mango"), ["claude", "codex"]);
        assert.deepEqual(agentsOf("cherry"), ["claude"]);
        assert.deepEqual(agentsOf("peach"), ["claude"]);
        assert.deepEqual(agentsOf("plum"), ["codex"]);
        assert.equal(await mode(), "manual");
        // written as what differs, never as a whole list from the snapshot
        for (const p of posts) assert.equal(p.names !== undefined && p.name === undefined, true, `a restore must never write a whole list: ${JSON.stringify(p)}`);
        assert.ok(posts.some((p) => p.names.includes("mango")), JSON.stringify(posts));

        // All gives every item to every agent; Manual again leaves Codex its plum
        await head.locator(".lib-groupchips .lib-ag.all").click();
        await page.waitForFunction(() => document.querySelector("#view-library .lib-grouphead .lib-groupchips .lib-ag.all")?.getAttribute("aria-pressed") === "true");
        assert.equal(await mode(), "all");
        for (const n of ["mango", "cherry", "peach", "plum"]) assert.deepEqual(agentsOf(n), ["claude", "codex"], n);
        posts.length = 0;
        await head.locator(".lib-groupchips .lib-ag.manual").click();
        await page.waitForFunction(() => document.querySelector("#view-library .lib-grouphead .lib-groupchips .lib-ag.manual")?.getAttribute("aria-pressed") === "true");
        assert.deepEqual(agentsOf("plum"), ["codex"], "All then Manual took plum from Codex");
        assert.deepEqual(agentsOf("peach"), ["claude"]);
        // only what differs is written: mango was left as All made it
        assert.deepEqual([...new Set(posts.flatMap((p) => p.names))].sort(), ["cherry", "peach", "plum"], JSON.stringify(posts));

        assert.deepEqual(errors, []);
        await ctx.close();
      });

      // A hidden agent has no chip, so nothing on the page shows what it has.
      // Putting Manual back must write only what differs, for the agents the
      // group governs: a whole list written from the snapshot took away what
      // another client gave the hidden agent while the group was on All.
      await t.test(lang + ": a hidden agent keeps what it was given after the snapshot", async () => {
        const state = {
          hidden: ["ghost"],
          lib: {
            dir: `${HOME}/.magpie/library`, backups: `${HOME}/.magpie/backups`, home: HOME,
            agents: [agent("claude", "Claude Code", "claudecode-color"), agent("codex", "Codex", "openai"), agent("ghost", "Ghost", "openai")],
            instructions: { agents: [], sets: [] }, servers: [], foundServers: [], projects: [], foundSkills: [], problems: [],
            skills: [gh("acme/kit", "mango", ["claude"]), gh("acme/kit", "cherry", ["claude"]), gh("zed/tools", "pear", [])],
          },
        };
        const posts = [];
        const ctx = await browser.newContext({ viewport: { width: 980, height: 760 }, reducedMotion: "reduce" });
        await ctx.addInitScript(() => { try { localStorage.setItem("magpie.libTab", "skills"); } catch {} });
        const page = await ctx.newPage();
        page.setDefaultTimeout(5000);
        page.setDefaultNavigationTimeout(60000);
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.route("**/*", server(lang, state, posts));
        await page.goto("http://magpie.test/");
        await page.locator('button[data-view="library"]').click();
        const head = page.locator("#view-library .lib-grouphead").filter({ has: page.locator(".name", { hasText: /^acme\/kit$/ }) });
        await head.waitFor();
        const mode = () => head.locator(".lib-groupchips .lib-ag.mode.on").getAttribute("data-mode");
        const agentsOf = (name) => state.lib.skills.find((s) => s.name === name).agents.slice().sort();

        // the hidden agent has no chip anywhere on the page
        assert.equal(await page.locator('#view-library .lib-ag[data-agent="ghost"]').count(), 0);
        // Claude Code alone has them: the set the snapshot remembers
        assert.equal(await mode(), "manual");

        // All gives them to Codex too, and the snapshot stays what it was
        await head.locator(".lib-groupchips .lib-ag.all").click();
        await page.waitForFunction(() => document.querySelector("#view-library .lib-grouphead .lib-groupchips .lib-ag.all")?.getAttribute("aria-pressed") === "true");
        assert.deepEqual(agentsOf("mango"), ["claude", "codex"]);

        // another client gives the hidden agent mango while the group is on All
        state.lib.skills.find((s) => s.name === "mango").agents.push("ghost");
        assert.deepEqual(agentsOf("mango"), ["claude", "codex", "ghost"]);

        // Manual puts Claude Code's set back: Codex loses them, the hidden
        // agent keeps what it was given
        posts.length = 0;
        await head.locator(".lib-groupchips .lib-ag.manual").click();
        await page.waitForFunction(() => document.querySelector("#view-library .lib-grouphead .lib-groupchips .lib-ag.manual")?.getAttribute("aria-pressed") === "true");
        assert.deepEqual(agentsOf("mango"), ["claude", "ghost"], "a restore took mango from the hidden agent");
        assert.deepEqual(agentsOf("cherry"), ["claude"]);
        assert.deepEqual(agentsOf("pear"), [], "another repository's skill is left alone");
        // only what differs, for the agents the group governs, and no whole list
        assert.deepEqual(posts.map((p) => ({ names: [...(p.names || [])].sort(), agents: p.agents, on: p.on })),
          [{ names: ["cherry", "mango"], agents: ["codex"], on: false }], JSON.stringify(posts));
        for (const p of posts) assert.equal(p.name, undefined, `a restore must never write a whole list: ${JSON.stringify(p)}`);

        assert.deepEqual(errors, []);
        await ctx.close();
      });
    }
  });
}
