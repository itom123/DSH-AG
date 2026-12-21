// Disposable QA only. No loader, instrumentation or configuration in the product.
import fence from './customer-hostnet.cjs'
fence.host(import.meta.url)
