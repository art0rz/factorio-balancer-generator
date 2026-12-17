import { balancerName, encodeBlueprint, toBlueprint, type Balancer } from '@factorio-balancer/core';

self.addEventListener('message', ({ data: balancer, ports }: MessageEvent<Balancer>) => {
  ports[0]!.postMessage(encodeBlueprint(toBlueprint(balancer.layout, balancer.tier, balancerName(balancer))));
});
