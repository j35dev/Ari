import type { RpcRegistry } from '../rpc-registry'
import type { ChiefService } from './service'

/** The renderer's Chief methods; `chiefs.changed` tells it when to read again. */
export function registerChiefsRpc(r: RpcRegistry, chiefs: ChiefService): void {
  r.register('chiefs.list', () => chiefs.list())
  r.register('chiefs.get', ({ chiefId }) => chiefs.get(chiefId))
  r.register('chiefs.create', ({ chief }) => chiefs.create(chief))
  r.register('chiefs.update', ({ chiefId, patch }) => chiefs.update(chiefId, patch))
  r.register('chiefs.remove', ({ chiefId }) => chiefs.remove(chiefId))
  r.register('chiefs.board', ({ chiefId }) => chiefs.board(chiefId))
}
