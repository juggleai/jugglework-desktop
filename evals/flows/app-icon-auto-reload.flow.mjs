import http from "node:http";
import { loadVoiceoverParagraphs } from "../runner/voiceover.mjs";

const vo = await loadVoiceoverParagraphs("app-icon-auto-reload");
const ICON_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAmElEQVR4nO3QMREAIBDAsDeGA9wiEGRkoEP2Xmevc382OkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAO0B99yyDomP74MAAAAASUVORK5CYII=";
const ORG = { id: "org_eval_branding", name: "Acme Robotics", slug: "acme-robotics", role: "owner" };

function json(response, body) {
  response.writeHead(200, {
    "access-control-allow-headers": "authorization,content-type,x-jugglework-legacy-org-id,x-jugglework-legacy-org-id",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-origin": "*",
    "content-type": "application/json",
  });
  response.end(JSON.stringify(body));
}

async function startBrandingServer(ctx) {
  const icon = Buffer.from(ICON_BASE64, "base64");
  const server = http.createServer((request, response) => {
    const requestPath = request.url?.replace(/^\/api\/den/, "") ?? "";
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "access-control-allow-headers": "authorization,content-type,x-jugglework-legacy-org-id,x-jugglework-legacy-org-id",
        "access-control-allow-methods": "GET,POST,OPTIONS",
        "access-control-allow-origin": "*",
      });
      response.end();
      return;
    }
    if (requestPath === "/icon.png") {
      response.writeHead(200, { "access-control-allow-origin": "*", "content-type": "image/png" });
      response.end(icon);
      return;
    }
    if (requestPath === "/v1/me") {
      json(response, { user: { id: "usr_eval", email: "alex@acme.test", name: "Alex Chen" } });
      return;
    }
    if (requestPath === "/v1/me/orgs") {
      json(response, { orgs: [ORG], activeOrgId: ORG.id, activeOrgSlug: ORG.slug });
      return;
    }
    if (requestPath === "/v1/me/desktop-config") {
      const iconUrl = `http://127.0.0.1:${server.address().port}/icon.png`;
      json(response, {
        brandAppName: "Acme Work",
        brandLogoUrl: iconUrl,
        brandIconUrl: iconUrl,
        brandAccentColor: "violet",
      });
      return;
    }
    if (requestPath === "/v1/llm-providers") {
      json(response, { llmProviders: [] });
      return;
    }
    if (requestPath.startsWith("/v1/marketplaces")) {
      json(response, {
        items: [{
          id: "marketplace_eval",
          name: "Acme Extensions",
          description: "Organization-provided tools",
          status: "active",
          pluginCount: 3,
        }],
      });
      return;
    }
    if (requestPath === "/v1/app-version") {
      json(response, { minAppVersion: "0.17.1", latestAppVersion: "0.17.30", publishedDesktopVersions: ["0.17.30"] });
      return;
    }
    if (requestPath === "/v1/me/active-organization" && request.method === "POST") {
      json(response, { ok: true });
      return;
    }
    json(response, {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  ctx.brandingServer = server;
  ctx.denBaseUrl = `http://127.0.0.1:${server.address().port}`;
  ctx.org = ORG;
}

async function seedDesktopSession(ctx) {
  await ctx.eval(`(() => {
    localStorage.setItem('jugglework.den.authToken', 'eval-token');
    localStorage.setItem('jugglework.den.activeOrgId', ${JSON.stringify(ctx.org.id)});
    localStorage.setItem('jugglework.den.activeOrgSlug', ${JSON.stringify(ctx.org.slug)});
    localStorage.setItem('jugglework.den.activeOrgName', ${JSON.stringify(ctx.org.name)});
    localStorage.removeItem('jugglework.den.appliedBrandingFingerprint');
    localStorage.removeItem('jugglework.den.brandingRestartResume');
    return true;
  })()`);
  await ctx.control("eval.auth.set-base-url", { baseUrl: ctx.denBaseUrl });
  await ctx.eval("location.hash = '/onboarding'; location.reload()");
  await ctx.waitFor("Boolean(window.__juggleworkControl)", { timeoutMs: 45_000, label: "control API after onboarding reload" });
  await ctx.eval(`(() => {
    window.__juggleworkUpdateDownloadedForOnboarding = false;
    window.__juggleworkOnboardingInstallCalled = false;
    window.__juggleworkReadDesktopVersionMetadataEval = async () => ({
      minAppVersion: '0.17.1',
      latestAppVersion: '0.17.30',
      publishedDesktopVersions: ['0.17.30'],
    });
    // Exercise the Windows onboarding policy from any dev host.
    window.__juggleworkOnboardingPlatformEvalOverride = 'windows';
    window.__juggleworkOnboardingUpdaterEvalBridge = {
      getChannel: async () => ({ channel: 'stable', feedUrl: 'eval', currentVersion: '0.17.29' }),
      check: async () => ({
        available: true,
        currentVersion: '0.17.29',
        latestVersion: '0.17.30',
        channel: 'stable',
        feedUrl: 'eval',
        updateId: 'onboarding-update-0.17.30',
      }),
      download: async (updateId) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        window.__juggleworkUpdateDownloadedForOnboarding = true;
        return { ok: updateId === 'onboarding-update-0.17.30', updateId };
      },
      installAndRestart: async (updateId) => {
        window.__juggleworkOnboardingInstallCalled = true;
        return { ok: updateId === 'onboarding-update-0.17.30', updateId };
      },
    };
    window.dispatchEvent(new CustomEvent('jugglework-den-settings-changed', { detail: {} }));
    window.dispatchEvent(new CustomEvent('jugglework-den-session-updated', { detail: { token: 'eval-token' } }));
    return true;
  })()`);
}

export default {
  id: "app-icon-auto-reload",
  title: "Windows cloud onboarding enters the workspace without a branding restart",
  kind: "user-facing",
  steps: [
    {
      name: "Organization resources",
      run: async (ctx) => {
        await ctx.prove("A signed-in member lands straight on the branded organization's resources", {
          voiceover: vo[0],
          action: async () => {
            await startBrandingServer(ctx);
            await seedDesktopSession(ctx);
            // This member belongs to exactly one organization, so onboarding
            // adopts it instead of showing a one-item picker.
            await ctx.waitForText("Continue to workspace", { timeoutMs: 45_000 });
            await ctx.waitFor("document.body.innerText.trim() !== 'Preparing workspace'", {
              timeoutMs: 45_000,
              label: "resource page visible after workspace preparation",
            });
            await ctx.waitFor(`(() => {
              const overlay = document.querySelector('[role="status"][aria-live="polite"]');
              return !overlay || getComputedStyle(overlay).opacity === '0';
            })()`, { timeoutMs: 45_000, label: "boot overlay hidden" });
          },
          assert: async () => {
            await ctx.expectNoText("Choose your organization");
            await ctx.expectText("You have access to the following resources");
            await ctx.expectText("Continue to workspace");
          },
          screenshot: {
            name: "organization-resources",
            requireText: ["Acme Robotics", "You have access to the following resources", "Continue to workspace"],
            hashIncludes: "/onboarding",
          },
        });
      },
    },
    {
      name: "Enter the workspace without restarting",
      run: async (ctx) => {
        await ctx.prove("Windows applies and saves branding without interrupting onboarding for a restart", {
          voiceover: vo[1],
          action: async () => {
            await ctx.clickText("Continue to workspace", { timeoutMs: 10_000 });
            await ctx.waitFor("location.hash.includes('/session')", { timeoutMs: 45_000, label: "workspace session route" });
            await ctx.waitFor(`(() => {
              const overlay = document.querySelector('[role="status"][aria-live="polite"]');
              return !overlay || getComputedStyle(overlay).opacity === '0';
            })()`, { timeoutMs: 45_000, label: "boot overlay hidden in workspace" });
          },
          assert: async () => {
            await ctx.expectNoText("Restart JuggleWork");
            await ctx.expectNoText("Continue without restarting");
            ctx.assert(await ctx.eval("window.__juggleworkUpdateDownloadedForOnboarding === false"), "Onboarding unexpectedly staged an update for a branding restart.");
            ctx.assert(await ctx.eval("window.__juggleworkOnboardingInstallCalled === false"), "Onboarding unexpectedly installed an update.");
            const config = await ctx.eval(`(() => {
              const suffix = '::' + ${JSON.stringify(ctx.org.id)};
              const key = Object.keys(localStorage).find((candidate) => candidate.startsWith('jugglework.den.desktopConfig:') && candidate.endsWith(suffix));
              return JSON.parse(key ? localStorage.getItem(key) ?? '{}' : '{}');
            })()`);
            ctx.assert(config.brandAppName === "Acme Work", "Fresh desktop config did not cache the branded app name.");
            ctx.assert(typeof config.brandIconUrl === "string", "Fresh desktop config did not cache the app icon.");
            const bootstrap = await ctx.eval("window.__JUGGLEWORK_ELECTRON__.invokeDesktop('getDesktopBootstrapConfig')", { awaitPromise: true });
            ctx.assert(bootstrap.brandAppName === config.brandAppName, "The name was not saved for the next launch.");
            ctx.assert(bootstrap.brandIconUrl === config.brandIconUrl, "The icon URL was not saved for the next launch.");
            ctx.assert(
              await ctx.eval("localStorage.getItem('jugglework.den.brandingRestartResume') === null"),
              "Onboarding unexpectedly wrote a restart resume marker.",
            );
            await new Promise((resolve) => ctx.brandingServer.close(resolve));
          },
          screenshot: {
            name: "workspace-without-branding-restart",
            rejectText: ["Choose your organization", "Restart JuggleWork"],
            hashIncludes: "/session",
          },
        });
      },
    },
  ],
};
