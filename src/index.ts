import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { chromium, type Browser, type Page } from "playwright";
import * as z from "zod";

const CAPTURE_SCRIPT_URL = "https://mcp.figma.com/mcp/html-to-design/capture.js";

const TRIGGER_CAPTURE_SCRIPT = `
(function() {
  function triggerCapture() {
    var searchParams = new URLSearchParams(window.location.search);
    if (searchParams.has('capture')) {
      var delay = parseInt(searchParams.get('figmadelay')) || 1000;
      var selector = searchParams.get('selector') || 'body';

      setTimeout(function() {
        window.figma.captureForDesign({ selector: selector }).then(function() {
          var url = new URL(window.location.href);
          url.search = '';
          history.replaceState(null, '', url.pathname + url.hash);
        }).catch(function(err) {
          console.error('Figma capture failed:', err);
        });
      }, delay);
      return;
    }

    var hash = window.location.hash;
    if (hash.includes('?')) {
      var hashWithoutLeading = hash.startsWith('#') ? hash.slice(1) : hash;
      var questionMarkIndex = hashWithoutLeading.indexOf('?');
      var params = new URLSearchParams(hashWithoutLeading.slice(questionMarkIndex));

      if (params.has('capture')) {
        var delay = parseInt(params.get('figmadelay')) || 1000;
        var selector = params.get('selector') || 'body';

        setTimeout(function() {
          window.figma.captureForDesign({ selector: selector }).then(function() {
            var path = hashWithoutLeading.slice(0, questionMarkIndex);
            history.replaceState(null, '', '#' + path);
          }).catch(function(err) {
            console.error('Figma capture failed:', err);
          });
        }, delay);
      }
    }
  }

  window.addEventListener('hashchange', triggerCapture);
  window.addEventListener('popstate', triggerCapture);

  var originalPushState = history.pushState;
  history.pushState = function() {
    var args = Array.prototype.slice.call(arguments);
    originalPushState.apply(this, args);
    triggerCapture();
  };

  var originalReplaceState = history.replaceState;
  history.replaceState = function() {
    var args = Array.prototype.slice.call(arguments);
    originalReplaceState.apply(this, args);
    triggerCapture();
  };

  window.addEventListener('load', triggerCapture);
})();
`;

interface CaptureResult {
  success: boolean;
  message: string;
}

async function captureWebpage(
  url: string,
  selector: string = "body",
  delay: number = 1000
): Promise<CaptureResult> {
  let browser: Browser | null = null;

  try {
    console.error(`Starting capture for URL: ${url}`);
    console.error(`Selector: ${selector}, Delay: ${delay}ms`);

    browser = await chromium.launch({
      headless: false,
      // Keep browser open, don't close when script finishes
    });
    const context = await browser.newContext();
    const page: Page = await context.newPage();

    await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
    console.error(`Page loaded: ${url}`);

    // Inject Figma capture script using evaluate
    await page.evaluate(async (scriptUrl) => {
      return new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = scriptUrl;
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Failed to load capture script'));
        document.head.appendChild(script);
      });
    }, CAPTURE_SCRIPT_URL);
    console.error(`Injected capture script: ${CAPTURE_SCRIPT_URL}`);

    await page.waitForFunction(
      () => typeof (globalThis as any).figma !== "undefined" && typeof (globalThis as any).figma.captureForDesign === "function",
      { timeout: 10000 }
    );
    console.error(`Figma capture API ready`);

    // Inject triggerCapture script
    await page.evaluate(TRIGGER_CAPTURE_SCRIPT);
    console.error(`Injected triggerCapture script`);

    const captureUrl = new URL(url);
    captureUrl.searchParams.set("capture", "1");
    captureUrl.searchParams.set("figmadelay", delay.toString());
    captureUrl.searchParams.set("selector", selector);

    console.error(`Navigating to capture URL: ${captureUrl.toString()}`);

    await page.goto(captureUrl.toString(), { waitUntil: "networkidle", timeout: 30000 });

    // Re-inject scripts after navigation (page reloads and loses injected scripts)
    await page.evaluate(async (scriptUrl) => {
      return new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = scriptUrl;
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Failed to load capture script'));
        document.head.appendChild(script);
      });
    }, CAPTURE_SCRIPT_URL);

    await page.evaluate(TRIGGER_CAPTURE_SCRIPT);

    // Short delay to let capture initiate
    await page.waitForTimeout(2000);

    console.error(`\n========================================`);
    console.error(`Browser opened! Please complete the following:`);
    console.error(`1. Switch to the browser window`);
    console.error(`2. Complete the capture in Figma`);
    console.error(`3. Close the browser window when done - this will exit the process`);
    console.error(`========================================\n`);

    // Listen for browser close event
    context.on('close', () => {
      console.error(`Browser closed, exiting...`);
      process.exit(0);
    });

    // Return immediately - browser stays open, process will exit when browser closes
    return {
      success: true,
      message: `Browser opened for ${url}. Please complete the capture in the browser window. Close the browser manually when done.`
    };
  } catch (error) {
    if (browser) {
      await browser.close();
    }
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`Capture failed: ${errorMessage}`);
    return {
      success: false,
      message: `Capture failed: ${errorMessage}`
    };
  } finally {
    // Ensure browser stays open on success - user closes it manually
    // On error, browser is already closed in catch block above
  }
}

const server = new McpServer({
  name: "figma-capture",
  version: "1.0.0",
});

server.registerTool(
  "capture_webpage",
  {
    title: "Capture Webpage",
    description: "Capture a webpage using Figma's HTML-to-design feature. Supports both history and hash router modes.",
    inputSchema: {
      url: z.string().describe("The URL of the webpage to capture (e.g., http://localhost:5173, https://example.com)"),
      selector: z.string().default("body").describe("CSS selector of the element to capture"),
      delay: z.number().default(1000).describe("Delay in milliseconds before triggering capture")
    }
  },
  async ({ url, selector, delay }) => {
    const result = await captureWebpage(url, selector ?? "body", delay ?? 1000);
    return {
      content: [
        {
          type: "text",
          text: result.message
        }
      ]
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Figma Capture MCP server started");
}

main().catch(console.error);
