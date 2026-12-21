import { readFile, writeFile } from 'node:fs/promises'
import { webAliases } from '../lib/web-alias.ts'
import { dirname, join, resolve } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { gzipSync } from 'node:zlib'
import { build } from 'vite-plus'
import type { Rolldown } from 'vite-plus'
import { extensionModules } from './vite-extensions.ts'

export interface WebBuildRequest {
  ultimateRoot: string
  projectRoot: string
  userHome: string
  outDir: string
  resultFile: string
  cacheDir: string
  broken: Record<string, string>
}
export type WebBuildResult = { inputs: string[] } | { error: { file?: string; message: string } }

const externalSourceMapsForStackTraces = true
const componentNamesInStackTraces = true
const absoluteSourcePath = (source: string, map: string) => resolve(dirname(map), source)
const minPrecompressedBytes = 1024

const request = JSON.parse(process.argv[2]) as WebBuildRequest
let result: WebBuildResult
try {
  const output = (await build({
    configFile: resolve(request.ultimateRoot, 'vite.config.ts'),
    configLoader: 'native',
    root: resolve(request.ultimateRoot, 'web'),
    cacheDir: request.cacheDir,
    logLevel: 'error',
    resolve: { alias: webAliases(request.ultimateRoot) },
    plugins: [
      extensionModules(request.ultimateRoot, request.projectRoot, request.userHome, request.broken),
    ],
    build: {
      outDir: request.outDir,
      emptyOutDir: true,
      sourcemap: externalSourceMapsForStackTraces,
      rolldownOptions: {
        output: {
          keepNames: componentNamesInStackTraces,
          sourcemapPathTransform: absoluteSourcePath,
        },
      },
      reportCompressedSize: false,
      chunkSizeWarningLimit: Number.POSITIVE_INFINITY,
    },
  })) as Rolldown.RolldownOutput
  const startup = output.output.find(
    (item) =>
      item.type === 'chunk' &&
      item.facadeModuleId === join(request.ultimateRoot, 'web/src/start.solid.tsx'),
  )
  if (startup) {
    const chunks = new Map(
      output.output.flatMap((item) => (item.type === 'chunk' ? [[item.fileName, item]] : [])),
    )
    const preloads = new Set<string>()
    function preload(name: string) {
      const chunk = chunks.get(name)
      if (!chunk || preloads.has(name)) return
      preloads.add(name)
      for (const imported of chunk.imports) preload(imported)
    }
    preload(startup.fileName)
    const link = (name: string, marker = '') =>
      `<link rel="modulepreload" crossorigin href="/${name}"${marker}>`
    const links = [...preloads].map((name) =>
      link(name, name === startup.fileName ? ' data-ultimate-activation-gated' : ''),
    )
    const appPreloads = preloads.size
    for (const chunk of chunks.values())
      if (chunk.isDynamicEntry && chunk.facadeModuleId?.endsWith('/web.solid.tsx'))
        preload(chunk.fileName)
    const facets = [...preloads].slice(appPreloads).map((name) => link(name))
    const index = join(request.outDir, 'index.html')
    await writeFile(
      index,
      (await readFile(index, 'utf8')).replace(
        '</head>',
        `${links.join('\n')}\n<template id="prerender-preloads">${facets.join('')}</template>\n</head>`,
      ),
    )
  }
  for (const item of output.output)
    if (/\.(js|css|svg|wasm)$/.test(item.fileName) && item.fileName.startsWith('assets/')) {
      const file = join(request.outDir, item.fileName)
      const content = await readFile(file)
      if (content.length > minPrecompressedBytes) await writeFile(file + '.gz', gzipSync(content))
    }
  const inputs = output.output.flatMap((chunk) => (chunk.type === 'chunk' ? chunk.moduleIds : []))
  result = {
    inputs: [...new Set(inputs.filter((id) => id.startsWith('/')).map((id) => id.split('?')[0]))],
  }
} catch (error) {
  const first = (error as { errors?: { id?: string; loc?: { file?: string }; message: string }[] })
    .errors?.[0]
  const message = stripVTControlCharacters(first?.message ?? String(error))
  const relativeCodeFrameFile = /╭─\[ (.+?):\d+:\d+ \]/.exec(message)?.[1]
  const file =
    first?.id ??
    first?.loc?.file ??
    (relativeCodeFrameFile && resolve(request.ultimateRoot, relativeCodeFrameFile))
  result = {
    error: {
      file,
      message:
        relativeCodeFrameFile && file ? message.replace(relativeCodeFrameFile, file) : message,
    },
  }
}
await writeFile(request.resultFile, JSON.stringify(result))
