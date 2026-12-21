const loopbackHosts = ['ultimate.localhost', '127.0.0.1', 'localhost', '[::1]']

export function pairingOriginPort(origin: unknown) {
  if (typeof origin !== 'string') return undefined
  const url = URL.parse(origin)
  return url?.protocol === 'http:' && url.origin === origin && loopbackHosts.includes(url.hostname)
    ? url.port || '80'
    : undefined
}
