// Run with Node's test runner and Playwright on the module path; see README.md.
// A server's or a skill's Off | Manual | All (Discord: MCP 服务器 SKILL 都得
// 一个个选): one click on All gives the item to every agent shown that can
// take it — not one whose chip is greyed out (an SSE server for an agent
// without SSE), not one hidden on the Agents page, which keeps what it has —
// in a single write; Off takes it from every one; Manual puts back the set
// last picked by hand, kept in localStorage across a reload. A segment
// already showing what the row has does nothing on a click. An agent that
// couldn't be given it is named in the toast with how many have it. A
// greyed-out chip's click says why it is grey and changes nothing. The click
// moves nothing. In English and Chinese. No backend: the API is faked here.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { chromium, webkit } = require("playwright");

const assets = path.resolve(__dirname, "../assets");
const HOME = "/Users/loosheng";
const agent = (id, name, icon, more = {}) => ({ id, name, icon, skills: `${HOME}/.${id}/skills`, mcp: `${HOME}/.${id}/mcp.json`, ...more });
const base = () => ({
  dir: `${HOME}/.magpie/library`, backups: `${HOME}/.magpie/backups`, home: HOME,
  // Pi has no MCP file, Droid no skills folder; Codex and Droid no SSE
  agents: [
    agent("claude", "Claude Code", "claudecode-color"),
    agent("codex", "Codex", "codex-color", { noSSE: true }),
    agent("zcode", "ZCode", "zcode"),
    agent("pi", "Pi", "pi", { mcp: "" }), // skills only
    agent("gemini", "Gemini CLI", "gemini-color"), // hidden on the Agents page
    agent("droid", "Droid", "factory", { noSSE: true, skills: "" }),
  ],
  instructions: { agents: [], sets: [] }, foundServers: [], projects: [], foundSkills: [],
  servers: [
    { name: "files", transport: "stdio", command: "npx", args: ["files-mcp"], agents: ["claude", "gemini"] },
    { name: "events", transport: "sse", url: "https://example.com/sse", agents: [] },
  ],
  skills: [{ name: "pdf", kind: "folder", description: "d", source: `${HOME}/skills/pdf`, agents: ["codex"] }],
});

function server(lang, posts, fail, fixture = base(), hold = null) {
  let lib = fixture;
  return async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (url.pathname === "/boot.js") return route.fulfill({ contentType: "text/javascript", body: `window.bootPrefs = {lang:"${lang}",theme:"light",web:true};` });
    if (url.pathname === "/wails/runtime.js") return route.fulfill({ contentType: "text/javascript", body: "export const Window = {};" });
    if (url.pathname === "/api/state") return route.fulfill({ json: { agents: [], profiles: [], settings: { lang, agentsHidden: ["gemini"] } } });
    if (url.pathname === "/api/plugins") return route.fulfill({ json: { plugins: [] } });
    if (url.pathname === "/api/library") return route.fulfill({ json: lib });
    const m = /^\/api\/library\/(servers|skills)\/agents$/.exec(url.pathname);
    if (m) {
      const body = req.postDataJSON();
      posts.push({ path: m[1], ...body });
      // a write held open, to click while it is on its way (one at a time)
      if (hold && !hold.done) { hold.asked = body; await new Promise((r) => { hold.open = r; }); }
      lib = structuredClone(lib);
      const item = lib[m[1]].find((x) => x.name === body.name);
      item.agents = body.agents;
      const what = (m[1] === "servers" ? "mcp:" : "skill:") + body.name;
      const problems = fail && body.agents.includes(fail.agent) ? [{ agent: fail.agent, what, error: fail.error }] : [];
      item.problems = Object.fromEntries(problems.map((p) => [p.agent, p.error]));
      return route.fulfill({ json: { ...lib, problems, result: { changed: body.agents.filter((a) => !problems.some((p) => p.agent === a)), problems } } });
    }
    if (url.pathname === "/api/usage/quotas") return route.fulfill({ json: [] });
    if (url.pathname === "/api/groups") return route.fulfill({ json: { groups: [] } });
    if (url.pathname === "/api/providers") return route.fulfill({ json: { providers: [], gateway: { running: true } } });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: {} });
    const file = path.join(assets, url.pathname === "/" ? "index.html" : url.pathname);
    const contentType = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" }[path.extname(file)];
    try { await route.fulfill({ body: await fs.readFile(file), contentType }); } catch { await route.fulfill({ status: 404, body: "" }); }
  };
}

const words = {
  en: {
    all: "All", off: "Off", manual: "Manual",
    on: "files is on for all 4 agents", none: "files is off for every agent",
    partial: "events is on for 1 of 2 agents — ZCode: config.json: permission denied",
    skill: "pdf is on for all 4 agents",
    hint: "Click individual agent icons to pick a custom set",
    restored: (n) => `files restored to ${n} agents`,
    why: {
      "claude-desktop": "Claude Desktop takes a remote server only while it is on magpie's gateway",
      codex: "Codex can't reach a server over SSE — only a command or streamable HTTP",
    },
  },
  zh: {
    all: "全部", off: "关闭", manual: "手动",
    on: "已为全部 4 个 Agent 启用 files", none: "已从所有 Agent 中移除 files",
    partial: "events 已在 2 个 Agent 中的 1 个启用 — ZCode：config.json: permission denied",
    skill: "已为全部 4 个 Agent 启用 pdf",
    hint: "点击各个 Agent 图标，自行挑选一组",
    restored: (n) => `已将 files 恢复到 ${n} 个 Agent`,
    why: {
      "claude-desktop": "Claude Desktop 只有在使用 magpie 的网关时才能连接远程服务器",
      codex: "Codex 不支持 SSE 服务器 — 只支持命令或 Streamable HTTP",
    },
  },
};

// LANGS narrows a run to some of the languages
const LANGS = process.env.LANGS ? process.env.LANGS.split(",") : ["en", "zh"];

for (const engine of (process.env.BROWSER ? [process.env.BROWSER] : ["chromium", "webkit"])) {
  test(engine + ": a server's or skill's All chip", async (t) => {
    assert(["chromium", "webkit"].includes(engine), "BROWSER must be chromium or webkit");
    const browser = await (engine === "webkit" ? webkit.launch() : chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chromium" }));
    const errors = [];
    t.after(async () => {
      if (errors.length) console.log(errors);
      await browser.close();
    });
    const open = async (lang, tab, posts, fail, { width = 980, fixture, manual, hold } = {}) => {
      const ctx = await browser.newContext({ viewport: { width, height: 800 } }); // the MCP tab fits, its "Project servers" too
      await ctx.addInitScript((tab) => { try { localStorage.setItem("magpie.libTab", tab); } catch {} }, tab);
      if (manual) await ctx.addInitScript((m) => { try { localStorage.setItem("magpie.libManualAgents", JSON.stringify(m)); } catch {} }, manual);
      const page = await ctx.newPage();
      // a closed page takes its context with it: forty of them left open
      // exhaust the browser before the last test is reached
      page.on("close", () => ctx.close().catch(() => {}));
      page.setDefaultTimeout(5000);
      page.setDefaultNavigationTimeout(60000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("http://magpie.test/**", server(lang, posts, fail, fixture, hold));
      await page.goto("http://magpie.test/");
      await page.locator('button[data-view="library"]').click();
      await page.locator("#view-library .lib-body:not(.lib-skel) .lib-row").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      return page;
    };
    // the page drawn again from the same fixture, its localStorage kept
    const reload = async (page) => {
      await page.reload();
      await page.locator('button[data-view="library"]').click();
      await page.locator("#view-library .lib-body:not(.lib-skel) .lib-row").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      return page;
    };
    const saved = (page, key) => page.evaluate((k) => { try { return JSON.parse(localStorage.getItem("magpie.libManualAgents") || "{}")[k] || null; } catch { return null; } }, key);
    const row = (page, name) => page.locator("#view-library .lib-row:not(.lib-hub)").filter({ has: page.locator(".name", { hasText: new RegExp("^" + name + "$") }) });
    const toast = (page, text) => page.waitForFunction((text) => document.querySelector("#status").textContent === text, text).catch(async () => {
      assert.equal(await page.locator("#status").textContent(), text);
    });
    // clicked where it is, and the page not moved by it. A write that fails
    // puts the problems card in above the list: the page follows it down, as
    // it does for any click, so only a click that writes nothing is held at
    // the top here.
    const click = async (page, loc) => {
      const top = await page.evaluate(() => document.querySelector("#view-library").scrollTop);
      await loc.click();
      assert.equal(await page.evaluate(() => document.querySelector("#view-library").scrollTop), top);
    };
    const lit = (r) => r.locator(".lib-ag[data-agent]").evaluateAll((cs) => cs.filter((c) => c.getAttribute("aria-pressed") === "true").map((c) => c.dataset.agent));
    // which of Off, Manual and All the row shows
    const modeOf = (r) => r.locator(".lib-agents > .lib-ag.mode.on").getAttribute("data-mode");

    for (const lang of ["en", "zh"]) {
      for (const width of [560, 980]) {
        await t.test(`${lang}: All stays under a stationary pointer with 14 agents at ${width}px`, async () => {
          const fixture = base(), posts = [];
          fixture.agents = Array.from({ length: 14 }, (_, i) => agent("a" + i, "Agent " + i, "codex-color"));
          fixture.servers = [{ name: "files", transport: "stdio", command: "codex", args: ["mcp-server"], agents: [] }];
          const page = await open(lang, "mcp", posts, null, { width, fixture });
          await page.mouse.move(0, 0);
          const r = row(page, "files"), all = r.locator(".lib-ag.all");
          await r.evaluate(async (r) => {
            await Promise.all(r.parentElement.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})));
          });
          const before = await all.boundingBox();
          const point = { x: before.x + before.width / 2, y: before.y + before.height / 2 };
          await page.mouse.move(point.x, point.y);
          const samples = await all.evaluate(async (c, point) => {
            const samples = [];
            for (let i = 0; i < 60; i++) {
              await new Promise(requestAnimationFrame);
              const a = c.getBoundingClientRect(), row = c.closest(".lib-row").getBoundingClientRect();
              samples.push({ x: a.x, y: a.y, height: row.height, hit: document.elementFromPoint(point.x, point.y)?.closest("button") === c });
            }
            return samples;
          }, point);
          assert.ok(samples.every((s) => s.hit), "All moved out from under the stationary pointer");
          assert.ok(samples.every((s) => Math.abs(s.x - before.x) <= 1 && Math.abs(s.y - before.y) <= 1), "All moved as the chips spread: " + JSON.stringify({ before, samples: samples.filter((s) => Math.abs(s.x - before.x) > 1 || Math.abs(s.y - before.y) > 1).slice(0, 3) }));
          assert.ok(Math.max(...samples.map((s) => s.height)) - Math.min(...samples.map((s) => s.height)) <= 1, "the row kept wrapping and unwrapping");
          assert.equal(posts.length, 0, "hover must not change agent assignments");
          await page.mouse.click(point.x, point.y);
          await page.waitForFunction(() => document.querySelector(".lib-ag.all").getAttribute("aria-pressed") === "true");
          assert.equal(posts.length, 1);
          assert.equal(posts[0].agents.length, 14);
          await page.close();
        });
      }

      await t.test(lang + ": Off | Manual | All gives a server to every agent that can take it, and takes it from all", async () => {
        const posts = [];
        const page = await open(lang, "mcp", posts);
        const r = row(page, "files");
        const all = r.locator(".lib-ag.all"), off = r.locator(".lib-ag.off"), manual = r.locator(".lib-ag.manual");
        assert.deepEqual(await r.locator(".lib-agents > .lib-ag.mode").evaluateAll((cs) => cs.map((c) => c.dataset.mode)), ["off", "manual", "all"]);
        assert.deepEqual(await r.locator(".lib-agents > .lib-ag.mode").evaluateAll((cs) => cs.map((c) => c.textContent)), [words[lang].off, words[lang].manual, words[lang].all]);
        // files starts on Claude Code alone, hidden Gemini CLI aside: Manual
        assert.equal(await modeOf(r), "manual");
        assert.equal(await all.getAttribute("aria-pressed"), "false");
        // the segments come first, and no chip covers them
        assert.equal(await r.locator(".lib-agents > :first-child").evaluate((c) => c.dataset.mode), "off");
        const [a, next] = await r.locator(".lib-agents > .lib-ag").evaluateAll((cs) => [cs[2], cs[3]].map((c) => c.getBoundingClientRect().toJSON()));
        assert.ok(next.left >= a.right, `the first chip overlaps All: ${a.right} > ${next.left}`);

        await click(page, all);
        // Gemini CLI, hidden, keeps it; Pi has no MCP
        await toast(page, words[lang].on);
        assert.deepEqual(posts.map((p) => [p.path, p.name, [...p.agents].sort()]), [["servers", "files", ["claude", "codex", "droid", "gemini", "zcode"]]]);
        assert.deepEqual(await lit(r), ["claude", "codex", "zcode", "droid"]);
        assert.equal(await all.getAttribute("aria-pressed"), "true");
        assert.equal(await modeOf(r), "all");

        // All again does nothing at all
        await click(page, all);
        await page.waitForTimeout(250);
        assert.equal(posts.length, 1, "All lit must not take the item away");
        assert.equal(await modeOf(r), "all");

        await click(page, off);
        await toast(page, words[lang].none);
        assert.equal(await modeOf(r), "off");
        assert.deepEqual(posts[1].agents, ["gemini"]);
        assert.deepEqual(await lit(r), []);

        // Off again does nothing either
        await click(page, off);
        await page.waitForTimeout(250);
        assert.equal(posts.length, 2, "Off lit must not give the item back");
        assert.equal(await modeOf(r), "off");
        await page.close();
      });

      await t.test(lang + ": an SSE server's All leaves out an agent without SSE, and names one that couldn't take it", async () => {
        const posts = [];
        const page = await open(lang, "mcp", posts, { agent: "zcode", error: "config.json: permission denied" });
        const r = row(page, "events");
        // the click moves nothing of the reader's own: the problems card the
        // failed write brings in above the list is followed, not run past, so
        // the row clicked is still whole on the screen
        await r.locator(".lib-ag.all").click();
        await toast(page, words[lang].partial);
        const onScreen = await r.evaluate((el) => { const b = el.getBoundingClientRect(), v = document.querySelector("#view-library").getBoundingClientRect(); return b.top >= v.top - 0.5 && b.bottom <= v.bottom + 0.5; });
        assert.equal(onScreen, true, "the row clicked was scrolled off the screen by its own click");
        assert.deepEqual([...posts[0].agents].sort(), ["claude", "zcode"]);
        assert.equal(await r.locator('.lib-ag[data-agent="zcode"]').evaluate((c) => c.classList.contains("warn")), true);
        assert.equal(await r.locator('.lib-ag[data-agent="codex"]').evaluate((c) => c.getAttribute("aria-disabled") === "true" && c.getAttribute("aria-pressed") === "false"), true);
        await page.close();
      });

      // 蓝猫 on Discord: Claude Desktop's chip for a remote server was grey,
      // and clicking it did nothing — no tooltip on a disabled button in
      // WebKit, nothing on a click. Now the click says why, and gives
      // nothing to the agent.
      await t.test(lang + ": a greyed-out chip's click says why, and changes nothing", async () => {
        const posts = [], fixture = base();
        fixture.agents.push(agent("claude-desktop", "Claude Desktop", "claude-color", { noRemote: true }));
        fixture.servers.push({ name: "docs", transport: "http", url: "https://example.com/mcp", agents: [] });
        const page = await open(lang, "mcp", posts, null, { fixture });
        for (const [name, id] of [["docs", "claude-desktop"], ["events", "codex"]]) {
          const c = row(page, name).locator(`.lib-ag[data-agent="${id}"]`);
          assert.equal(await c.getAttribute("aria-disabled"), "true");
          assert.equal(await c.evaluate((c) => c.disabled), false);
          // a person's click reaches it; Playwright's own waits for
          // aria-disabled to go, so it is forced
          const top = await page.evaluate(() => document.querySelector("#view-library").scrollTop);
          await c.click({ force: true });
          assert.equal(await page.evaluate(() => document.querySelector("#view-library").scrollTop), top);
          await toast(page, words[lang].why[id]);
          assert.equal(await c.getAttribute("aria-pressed"), "false");
        }
        assert.deepEqual(posts, []);
        // All passes over it: the HTTP server goes to the rest
        await click(page, row(page, "docs").locator(".lib-ag.all"));
        await page.waitForFunction(() => document.querySelector("#status").textContent !== "");
        assert.equal(posts.length, 1);
        assert.ok(!posts[0].agents.includes("claude-desktop"), JSON.stringify(posts[0].agents));
        await page.close();
      });

      await t.test(lang + ": a skill's All gives it to every agent with a skills folder", async () => {
        const posts = [];
        const page = await open(lang, "skills", posts);
        const r = row(page, "pdf");
        await click(page, r.locator(".lib-ag.all"));
        await toast(page, words[lang].skill);
        assert.deepEqual(posts.map((p) => [p.path, p.name, [...p.agents].sort()]), [["skills", "pdf", ["claude", "codex", "pi", "zcode"]]]);
        // the row's own click (open the SKILL.md) wasn't set off
        assert.equal(await page.locator("#modal").isHidden(), true);
        await page.close();
      });

      // ---- Manual: the set last picked by hand, put back in one write ----

      const KEY = "servers/agents\nfiles";
      // files on Claude Code alone (Gemini CLI hidden keeps it), four to pick
      const partial = () => { const f = base(); f.servers[0].agents = ["claude", "gemini"]; return f; };

      await t.test(lang + ": Manual → Off turns it off in one write, never through All", async () => {
        const posts = [];
        const page = await open(lang, "mcp", posts, null, { fixture: partial() });
        const r = row(page, "files");
        assert.equal(await modeOf(r), "manual");
        await click(page, r.locator(".lib-ag.off"));
        await toast(page, words[lang].none);
        assert.deepEqual(posts.map((p) => [...p.agents].sort()), [["gemini"]], "one write, straight off");
        assert.equal(await modeOf(r), "off");
        assert.deepEqual(await saved(page, KEY), ["claude"], "the set picked by hand is kept");
        await page.close();
      });

      await t.test(lang + ": Off → Manual puts the saved set back in one write, hidden agents kept", async () => {
        const posts = [], fixture = partial();
        fixture.servers[0].agents = ["gemini"]; // off, the hidden one keeping it
        const page = await open(lang, "mcp", posts, null, { fixture, manual: { [KEY]: ["claude", "zcode"] } });
        const r = row(page, "files");
        assert.equal(await modeOf(r), "off");
        assert.equal(await r.locator(".lib-ag.manual").getAttribute("aria-disabled"), null);
        await click(page, r.locator(".lib-ag.manual"));
        await toast(page, words[lang].restored(2));
        assert.deepEqual(posts.map((p) => [...p.agents].sort()), [["claude", "gemini", "zcode"]]);
        assert.deepEqual(await lit(r), ["claude", "zcode"]);
        assert.equal(await modeOf(r), "manual");
        await page.close();
      });

      await t.test(lang + ": All → Manual puts the saved set back, not every agent", async () => {
        const posts = [], fixture = partial();
        fixture.servers[0].agents = ["claude", "codex", "zcode", "droid", "gemini"];
        const page = await open(lang, "mcp", posts, null, { fixture, manual: { [KEY]: ["codex", "droid"] } });
        const r = row(page, "files");
        assert.equal(await modeOf(r), "all");
        await click(page, r.locator(".lib-ag.manual"));
        await toast(page, words[lang].restored(2));
        assert.deepEqual(posts.map((p) => [...p.agents].sort()), [["codex", "droid", "gemini"]]);
        assert.deepEqual(await lit(r), ["codex", "droid"]);
        await page.close();
      });

      await t.test(lang + ": the set picked by hand is kept across a reload", async () => {
        const posts = [];
        const page = await open(lang, "mcp", posts, null, { fixture: partial() });
        const r = () => row(page, "files");
        await click(page, r().locator('.lib-ag[data-agent="zcode"]'));
        await page.waitForFunction(() => document.querySelectorAll('#view-library .lib-server[data-server="files"] .lib-ag.on[data-agent]').length === 2);
        assert.deepEqual((await saved(page, KEY)).slice().sort(), ["claude", "zcode"]);
        await click(page, r().locator(".lib-ag.all"));
        await toast(page, words[lang].on);
        assert.deepEqual((await saved(page, KEY)).slice().sort(), ["claude", "zcode"], "All doesn't write over the set");
        await reload(page);
        assert.equal(await modeOf(r()), "all");
        assert.deepEqual((await saved(page, KEY)).slice().sort(), ["claude", "zcode"]);
        const before = posts.length;
        await click(page, r().locator(".lib-ag.manual"));
        await toast(page, words[lang].restored(2));
        assert.equal(posts.length, before + 1);
        assert.deepEqual([...posts.at(-1).agents].sort(), ["claude", "gemini", "zcode"]);
        await page.close();
      });

      await t.test(lang + ": clicking chips down to Off keeps the last set picked by hand", async () => {
        const posts = [];
        const page = await open(lang, "mcp", posts, null, { fixture: partial() });
        const r = row(page, "files");
        await click(page, r.locator('.lib-ag[data-agent="zcode"]'));
        await page.waitForFunction(() => document.querySelectorAll('#view-library .lib-server[data-server="files"] .lib-ag.on[data-agent]').length === 2);
        assert.deepEqual((await saved(page, KEY)).slice().sort(), ["claude", "zcode"]);
        // one at a time down to none: the last set of some, not all, is kept
        await click(page, r.locator('.lib-ag[data-agent="zcode"]'));
        await page.waitForFunction(() => document.querySelectorAll('#view-library .lib-server[data-server="files"] .lib-ag.on[data-agent]').length === 1);
        await click(page, r.locator('.lib-ag[data-agent="claude"]'));
        await page.waitForFunction(() => document.querySelectorAll('#view-library .lib-server[data-server="files"] .lib-ag.on[data-agent]').length === 0);
        assert.equal(await modeOf(r), "off");
        assert.deepEqual(await saved(page, KEY), ["claude"], "Off by hand doesn't erase the set");
        await click(page, r.locator(".lib-ag.manual"));
        await toast(page, words[lang].restored(1));
        assert.deepEqual(await lit(r), ["claude"]);
        await page.close();
      });

      await t.test(lang + ": clicking chips up to All keeps the last set picked by hand", async () => {
        const posts = [], fixture = partial();
        fixture.servers[0].agents = ["claude", "codex", "zcode", "gemini"];
        const page = await open(lang, "mcp", posts, null, { fixture });
        const r = row(page, "files");
        assert.equal(await modeOf(r), "manual");
        assert.deepEqual((await saved(page, KEY)).slice().sort(), ["claude", "codex", "zcode"]);
        await click(page, r.locator('.lib-ag[data-agent="droid"]'));
        await page.waitForFunction(() => document.querySelector('#view-library .lib-server[data-server="files"] .lib-ag.mode.all')?.classList.contains("on"));
        assert.equal(await modeOf(r), "all");
        assert.deepEqual((await saved(page, KEY)).slice().sort(), ["claude", "codex", "zcode"], "All by hand doesn't erase the set");
        await click(page, r.locator(".lib-ag.manual"));
        await toast(page, words[lang].restored(3));
        assert.deepEqual(await lit(r), ["claude", "codex", "zcode"]);
        await page.close();
      });

      await t.test(lang + ": with nothing picked by hand, Manual is grey and its click only says how", async () => {
        const posts = [], fixture = base();
        fixture.servers = [{ name: "files", transport: "stdio", command: "npx", args: ["files-mcp"], agents: [] }];
        const page = await open(lang, "mcp", posts, null, { fixture });
        const r = row(page, "files");
        const manual = r.locator(".lib-ag.manual");
        assert.equal(await modeOf(r), "off");
        assert.equal(await manual.getAttribute("aria-disabled"), "true");
        assert.equal(await manual.evaluate((c) => c.disabled), false, "not natively disabled: WebKit shows it no tooltip then");
        assert.equal(await manual.getAttribute("title"), words[lang].hint);
        // a person's click reaches it; Playwright's own waits for
        // aria-disabled to go, so it is forced
        const top = await page.evaluate(() => document.querySelector("#view-library").scrollTop);
        await manual.click({ force: true });
        assert.equal(await page.evaluate(() => document.querySelector("#view-library").scrollTop), top);
        await toast(page, words[lang].hint);
        await page.waitForTimeout(250);
        assert.deepEqual(posts, [], "a grey Manual writes nothing");
        assert.equal(await modeOf(r), "off");
        await page.close();
      });

      for (const width of [560, 980]) {
        await t.test(`${lang}: the three segments stay put and on one line at ${width}px`, async () => {
          const fixture = base(), posts = [];
          fixture.agents = Array.from({ length: 14 }, (_, i) => agent("a" + i, "Agent " + i, "codex-color"));
          fixture.servers = [{ name: "files", transport: "stdio", command: "codex", args: ["mcp-server"], agents: ["a0", "a1"] }];
          const page = await open(lang, "mcp", posts, null, { width, fixture });
          await page.mouse.move(0, 0);
          const r = row(page, "files");
          const segs = r.locator(".lib-agents > .lib-ag.mode");
          await r.evaluate(async (r) => {
            await Promise.all(r.parentElement.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})));
          });
          const before = await segs.evaluateAll((cs) => cs.map((c) => c.getBoundingClientRect().toJSON()));
          const chip = await r.locator(".lib-agents > .lib-ag[data-agent]").first().boundingBox();
          assert.ok(chip.x >= before[2].x + before[2].width, `the first chip overlaps the segments at ${width}px`);
          assert.ok(before.every((b, i) => i === 0 || Math.abs(b.y - before[0].y) < 0.5), "the segments wrapped onto two lines");
          const bounds = await r.boundingBox();
          assert.ok(before[2].x + before[2].width <= bounds.x + bounds.width + 0.5, "the segments run past their row");
          const point = { x: before[1].x + before[1].width / 2, y: before[1].y + before[1].height / 2 };
          await page.mouse.move(point.x, point.y);
          const samples = await r.locator(".lib-agents").evaluate(async (box, point) => {
            const cs = [...box.querySelectorAll(":scope > .lib-ag.mode")], out = [];
            for (let i = 0; i < 60; i++) {
              await new Promise(requestAnimationFrame);
              const row = box.closest(".lib-row").getBoundingClientRect();
              out.push({ xs: cs.map((c) => c.getBoundingClientRect().x), ys: cs.map((c) => c.getBoundingClientRect().y), height: row.height,
                hit: document.elementFromPoint(point.x, point.y)?.closest("button") === cs[1] });
            }
            return out;
          }, point);
          assert.ok(samples.every((s) => s.hit), "Manual moved out from under the stationary pointer");
          for (const s of samples) for (let i = 0; i < 3; i++) {
            assert.ok(Math.abs(s.xs[i] - before[i].x) <= 1 && Math.abs(s.ys[i] - before[i].y) <= 1, `a segment moved as the chips spread at ${width}px: ${JSON.stringify(s)}`);
          }
          assert.ok(Math.max(...samples.map((s) => s.height)) - Math.min(...samples.map((s) => s.height)) <= 1, "the row kept wrapping and unwrapping");
          assert.deepEqual(posts, []);
          await page.close();
        });
      }

      // ---- regressions the review found ----

      await t.test(lang + ": All keeps what an agent not installed here has", async () => {
        const posts = [], fixture = base();
        fixture.agents.push(agent("workbuddy", "WorkBuddy", "workbuddy", { gone: true }));
        // given to Claude Code and to WorkBuddy, which isn't installed here
        fixture.servers = [{ name: "files", transport: "stdio", command: "npx", args: ["files-mcp"], agents: ["claude", "workbuddy"] }];
        const page = await open(lang, "mcp", posts, null, { fixture });
        const r = row(page, "files");
        const wb = r.locator('.lib-ag[data-agent="workbuddy"]');
        assert.equal(await wb.evaluate((c) => c.classList.contains("gone")), true);
        assert.equal(await wb.getAttribute("aria-pressed"), "true");
        await click(page, r.locator(".lib-ag.all"));
        await page.waitForFunction(() => document.querySelectorAll('#view-library .lib-server[data-server="files"] .lib-ag.on[data-agent]').length >= 4);
        assert.ok(posts[0].agents.includes("workbuddy"), `All dropped the gone agent's assignment: ${JSON.stringify(posts[0].agents)}`);
        assert.ok(posts[0].agents.includes("claude"), JSON.stringify(posts[0].agents));
        await page.close();
      });

      await t.test(lang + ": a segment pressed by the keyboard while its row's write is on its way is not swallowed into a wrong state", async () => {
        const posts = [], hold = {};
        const page = await open(lang, "mcp", posts, null, { fixture: base(), hold });
        const r = row(page, "files");
        // the write is held open, so the row is between All and its answer
        await r.locator(".lib-ag.all").click();
        await page.waitForFunction(() => !!document.querySelector('#view-library .lib-server[data-server="files"] .lib-ag.mode[aria-disabled="true"]'));
        const segs = r.locator(".lib-agents > .lib-ag.mode");
        assert.deepEqual(await segs.evaluateAll((cs) => cs.map((c) => c.getAttribute("aria-disabled"))), ["true", "true", "true"], "the segments wait for the answer");
        // a keyboard activation now must not be sent on what the first click
        // has not changed yet
        await r.locator(".lib-ag.off").focus();
        await page.keyboard.press("Enter");
        await page.waitForTimeout(200);
        assert.equal(posts.length, 1, "a second segment's click went through while the first write was open");
        hold.done = true;
        hold.open?.();
        await page.waitForFunction(() => !document.querySelector('#view-library .lib-server[data-server="files"] .lib-ag.mode[aria-disabled="true"]'));
        assert.equal(await modeOf(r), "all", "the row ended up where the first click sent it");
        assert.equal(posts.length, 1);
        // and once it has settled the segments are live again
        await click(page, r.locator(".lib-ag.off"));
        await toast(page, words[lang].none);
        assert.equal(posts.length, 2);
        await page.close();
      });

      await t.test(lang + ": two tabs of one window keep each other's Manual sets", async () => {
        // the same context, so the same localStorage
        const ctx = await browser.newContext({ viewport: { width: 980, height: 800 } });
        await ctx.addInitScript(() => { try { localStorage.setItem("magpie.libTab", "mcp"); } catch {} });
        const posts = [];
        const mk = async () => {
          const page = await ctx.newPage();
          page.setDefaultTimeout(5000);
          page.on("pageerror", (e) => errors.push(e.message));
          await page.route("http://magpie.test/**", server(lang, posts, null, base()));
          await page.goto("http://magpie.test/");
          await page.locator('button[data-view="library"]').click();
          await page.locator("#view-library .lib-body:not(.lib-skel) .lib-row").first().waitFor();
          return page;
        };
        const key = "servers/agents\nfiles";
        const a = await mk(), b = await mk();
        // A saves the set for files, B for events: neither writes the other away
        await a.locator('#view-library .lib-server[data-server="files"] .lib-ag.manual').evaluate((c) => c.click());
        await a.waitForTimeout(150);
        await b.locator('#view-library .lib-server[data-server="events"] .lib-ag[data-agent="claude"]').click();
        await b.waitForTimeout(400);
        const store = await b.evaluate(() => JSON.parse(localStorage.getItem("magpie.libManualAgents") || "{}"));
        assert.ok(Array.isArray(store[key]) && store[key].length, `tab A's set was lost: ${JSON.stringify(store)}`);
        assert.ok(Object.keys(store).some((k) => k.includes("events")), `tab B's set is missing: ${JSON.stringify(store)}`);
        await ctx.close();
      });

      await t.test(lang + ": twenty agents on a 390px phone leave the last icon where it can be reached", async () => {
        const fixture = base(), posts = [];
        fixture.agents = Array.from({ length: 20 }, (_, i) => agent("a" + i, "Agent " + i, "codex-color"));
        fixture.servers = [{ name: "files", transport: "stdio", command: "codex", args: ["mcp-server"], agents: ["a0"] }];
        const page = await open(lang, "mcp", posts, null, { width: 390, fixture });
        await page.mouse.move(0, 0);
        await page.waitForTimeout(300);
        const r = row(page, "files");
        const last = r.locator('.lib-agents > .lib-ag[data-agent="a19"]');
        const box = await last.boundingBox();
        assert.ok(box, "the last icon is not drawn");
        assert.ok(box.x >= 0 && box.x + box.width <= 390 + 0.5, `the last icon is off the side: ${JSON.stringify(box)}`);
        assert.ok(box.y + box.height <= 800, "the last icon is off the foot of the window");
        // and it is the one under the pointer, not a neighbour on top of it
        assert.equal(await last.evaluate((c) => { const b = c.getBoundingClientRect(); return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest("button") === c; }), true, "another chip covers the last icon");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page scrolls sideways");
        await page.close();
      });
    }
    assert.deepEqual(errors, []);
  });
}
