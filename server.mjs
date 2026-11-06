import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const distDirectory = path.join(root, 'dist');
const dataDirectory = process.env.CAMPAIGN_DATA_DIR || '/tmp/fallout-equestria-campaign';
const campaignFile = path.join(dataDirectory, 'campaign.json');
const defaultCampaignFile = path.join(root, 'public', 'campaign.json');
const maxBodySize = 20 * 1024 * 1024;
const sessionLifetime = 12 * 60 * 60 * 1000;
const sessions = new Map();
const projectSourceFiles = new Set([
  'dev.mjs',
  'server.mjs',
  'render.yaml',
  'src/main.tsx',
  'src/index.css',
  'src/types/map.ts',
  'src/utils/octagon.ts',
  'src/utils/projectZip.ts',
  'src/components/AdminPanel.tsx',
  'src/components/ColorGradientPicker.tsx',
  'src/components/KeyLocationModal.tsx',
  'src/components/KeyLocationTooltip.tsx',
  'src/components/MapLabelItem.tsx',
  'src/components/Minimap.tsx',
  'src/components/OctagonItem.tsx',
  'src/components/SvgPatterns.tsx',
  'src/components/TacticalHud.tsx',
  'src/App.tsx'
]);
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp'
};

function sendJson(response, status, value, headers = {}) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    ...headers
  });
  response.end(JSON.stringify(value));
}

async function readRequestBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodySize) {
      const error = new Error('Request body is too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function getCampaign() {
  try {
    return await readFile(campaignFile, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const initialData = await readFile(defaultCampaignFile, 'utf8');
    await saveCampaign(initialData);
    return initialData;
  }
}

async function saveCampaign(contents) {
  await mkdir(dataDirectory, { recursive: true });
  const temporaryFile = `${campaignFile}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temporaryFile, contents, 'utf8');
  await rename(temporaryFile, campaignFile);
}

function getSession(request) {
  const sessionId = request.headers.cookie
    ?.split(';')
    .map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith('rp_admin_session='))
    ?.slice('rp_admin_session='.length);
  if (!sessionId) return false;
  const expiresAt = sessions.get(sessionId);
  if (!expiresAt || expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return false;
  }
  return true;
}

function isSecureRequest(request) {
  return request.headers['x-forwarded-proto'] === 'https' || Boolean(request.socket.encrypted);
}

function sessionCookie(request, sessionId, maxAge) {
  return [
    `rp_admin_session=${sessionId}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
    ...(isSecureRequest(request) ? ['Secure'] : [])
  ].join('; ');
}

function isValidCampaign(campaign) {
  return Boolean(
    campaign &&
    typeof campaign === 'object' &&
    campaign.gridSettings &&
    typeof campaign.gridSettings === 'object' &&
    campaign.octagons &&
    typeof campaign.octagons === 'object' &&
    !Array.isArray(campaign.octagons) &&
    Array.isArray(campaign.labels)
  );
}

async function serveStaticFile(request, response, pathname) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    sendJson(response, 400, { error: 'Invalid URL path' });
    return;
  }
  const requestedFile = path.resolve(distDirectory, `.${decodedPath}`);
  if (requestedFile !== distDirectory && !requestedFile.startsWith(`${distDirectory}${path.sep}`)) {
    sendJson(response, 403, { error: 'Forbidden' });
    return;
  }

  let filePath = requestedFile;
  try {
    const fileInfo = await stat(filePath);
    if (fileInfo.isDirectory()) filePath = path.join(filePath, 'index.html');
    await stat(filePath);
  } catch {
    if (path.extname(decodedPath)) {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    filePath = path.join(distDirectory, 'index.html');
  }

  try {
    const contents = await readFile(filePath);
    response.writeHead(200, {
      'Cache-Control': filePath.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable',
      'Content-Length': contents.length,
      'Content-Type': mimeTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream'
    });
    response.end(request.method === 'HEAD' ? undefined : contents);
  } catch (error) {
    console.error('Failed to serve static file', error);
    sendJson(response, 500, { error: 'Failed to read requested file' });
  }
}

const server = createServer(async (request, response) => {
  try {
    const requestUrl = new URL(request.url || '/', 'http://localhost');
    const pathname = requestUrl.pathname;

    if (pathname === '/api/auth') {
      if (request.method === 'GET') {
        sendJson(response, 200, { authenticated: getSession(request) });
        return;
      }
      if (request.method === 'POST') {
        const body = JSON.parse(await readRequestBody(request));
        const expected = Buffer.from(process.env.ADMIN_PASSWORD || 'DTDT228');
        const provided = Buffer.from(typeof body?.password === 'string' ? body.password : '');
        if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
          sendJson(response, 401, { error: 'Invalid administrator password' });
          return;
        }
        const sessionId = randomBytes(32).toString('hex');
        sessions.set(sessionId, Date.now() + sessionLifetime);
        sendJson(response, 200, { authenticated: true }, {
          'Set-Cookie': sessionCookie(request, sessionId, sessionLifetime / 1000)
        });
        return;
      }
      if (request.method === 'DELETE') {
        const sessionId = request.headers.cookie
          ?.split(';')
          .map((cookie) => cookie.trim())
          .find((cookie) => cookie.startsWith('rp_admin_session='))
          ?.slice('rp_admin_session='.length);
        if (sessionId) sessions.delete(sessionId);
        sendJson(response, 200, { authenticated: false }, {
          'Set-Cookie': sessionCookie(request, '', 0)
        });
        return;
      }
      sendJson(response, 405, { error: 'Method not allowed' }, { Allow: 'GET, POST, DELETE' });
      return;
    }

    if (pathname === '/api/campaign') {
      if (request.method === 'GET') {
        const campaign = await getCampaign();
        response.writeHead(200, {
          'Cache-Control': 'no-store',
          'Content-Type': 'application/json; charset=utf-8'
        });
        response.end(campaign);
        return;
      }
      if (request.method === 'PUT') {
        if (!getSession(request)) {
          sendJson(response, 401, { error: 'Administrator login required' });
          return;
        }
        const campaign = JSON.parse(await readRequestBody(request));
        if (!isValidCampaign(campaign)) {
          sendJson(response, 400, { error: 'Invalid campaign format' });
          return;
        }
        campaign.lastUpdated = new Date().toISOString();
        await saveCampaign(JSON.stringify(campaign, null, 2));
        sendJson(response, 200, { saved: true, lastUpdated: campaign.lastUpdated });
        return;
      }
      sendJson(response, 405, { error: 'Method not allowed' }, { Allow: 'GET, PUT' });
      return;
    }

    if (pathname.startsWith('/project-source/')) {
      const sourcePath = pathname.slice('/project-source/'.length);
      if (!projectSourceFiles.has(sourcePath)) {
        sendJson(response, 404, { error: 'Not found' });
        return;
      }
      const contents = await readFile(path.join(root, sourcePath));
      response.writeHead(200, {
        'Cache-Control': 'no-store',
        'Content-Length': contents.length,
        'Content-Type': 'text/plain; charset=utf-8'
      });
      response.end(contents);
      return;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(response, 405, { error: 'Method not allowed' }, { Allow: 'GET, HEAD' });
      return;
    }
    await serveStaticFile(request, response, pathname);
  } catch (error) {
    if (error instanceof SyntaxError) {
      sendJson(response, 400, { error: 'Invalid JSON body' });
      return;
    }
    if (error.status) {
      sendJson(response, error.status, { error: error.message });
      return;
    }
    console.error('Request failed', error);
    sendJson(response, 500, { error: 'Internal server error' });
  }
});

const port = Number(process.env.PORT || 3000);
server.listen(port, '0.0.0.0', () => {
  console.log(`Map server listening on port ${port}`);
});
