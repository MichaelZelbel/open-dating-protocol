// Browsers send every name that ends in .localhost to this machine themselves. Node asks the operating system, and many
// (a plain Ubuntu under Windows, for one) do not know such names. Importing this file gives Node the browser's answer.
import dns from 'node:dns'

const { lookup } = dns
dns.lookup = (name, options, callback) => {
  const [asked, done] = typeof options === 'function' ? [{}, options] : [options ?? {}, callback]
  if (!/(^|\.)localhost\.?$/i.test(name)) return lookup(name, options, callback)
  const here = { address: '127.0.0.1', family: 4 }
  process.nextTick(() => (asked.all ? done(null, [here]) : done(null, here.address, here.family)))
}
