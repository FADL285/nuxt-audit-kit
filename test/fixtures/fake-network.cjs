// Loaded before the guard, so it plays the part of the network below it: every name ending in
// .test has the address 203.0.113.10 (reserved for documentation), and that address is this machine.
const dns = require('node:dns')
const net = require('node:net')

const ADDRESS = '203.0.113.10'

const lookup = (host, options, done = options) => {
  const address = host.endsWith('.test') ? ADDRESS : '127.0.0.1'
  return options?.all ? done(null, [{ address, family: 4 }]) : done(null, address, 4)
}
// Node gives its own `lookup` this property, which `promisify` needs.
const symbol = Object.getOwnPropertySymbols(dns.lookup).find((s) => /promisify/i.test(String(s)))
if (symbol) lookup[symbol] = dns.lookup[symbol]
dns.lookup = lookup
dns.resolve4 = (_host, done) => done(null, [ADDRESS])
dns.resolveAny = (_host, done) => done(null, [{ type: 'A', address: ADDRESS, ttl: 60 }])
dns.promises.lookup = async () => ({ address: ADDRESS, family: 4 })
dns.promises.Resolver.prototype.resolve4 = async () => [ADDRESS]

const { connect } = net.Socket.prototype
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (options.host === ADDRESS || options.host?.endsWith('.test')) options.host = '127.0.0.1'
  return connect.apply(this, args)
}
