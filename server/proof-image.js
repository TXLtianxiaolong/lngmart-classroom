// Decode untrusted uploads outside the HTTP process, with a bounded input and timeout.
import { readFileSync } from 'node:fs';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

const data = readFileSync(0);
if (process.argv[2] === 'image/png') {
  if (
    data.length < 45 ||
    data.readUInt32BE(16) * data.readUInt32BE(20) > 12000000 ||
    data[28] !== 0 ||
    data.subarray(-8).toString('hex') !== '49454e44ae426082'
  )
    throw new Error('Invalid PNG');
  PNG.sync.read(data, { checkCRC: true });
} else {
  if (data.subarray(-2).toString('hex') !== 'ffd9') throw new Error('Invalid JPEG');
  jpeg.decode(data, { maxResolutionInMP: 12, maxMemoryUsageInMB: 160, tolerantDecoding: false });
}
process.stdout.write('{}');
