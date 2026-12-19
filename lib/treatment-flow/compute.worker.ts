import { compute, type Query } from './compute';

self.onmessage = ({ data }: MessageEvent<Query>) => self.postMessage(compute(data));
