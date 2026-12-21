import type { Manifest, Design } from './manifest.ts';
import { validatePortable } from './portable.ts';

// Adapter for existing deck controls only. Never serialize this projection.
// The original signed data and codec always remain separate from the WAV-only view.
export async function inspectPortable(entries: Map<string, Uint8Array>) {
  const result = await validatePortable(entries);
  const { editorial, representation, editionDigest } = result;
  const { codec } = representation;
  const audio = new Map<string, Uint8Array>();
  const images = new Map<string, Uint8Array>();
  const parties = new Map(editorial.parties.map(party => [party.partyId, party]));
  const credits: NonNullable<Manifest['credits']> = [];
  const credited = new Set<string>();
  const publishers = new Set<string>();
  const sides: Manifest['sides'] = editorial.sides.map(({side, tracks}) => ({
    label: side,
    items: tracks.map(track => {
      const id = track.recordingId;
      audio.set(id, entries.get('audio/' + id + '.' + codec)!);
      for (const credit of track.credits) {
        if (credited.has(credit.contributionId)) continue;
        credited.add(credit.contributionId);
        const party = parties.get(credit.partyId)!;
        if (credit.role === 'publisher') publishers.add(party.name);
        credits.push({ id: party.name, role: credit.role, scope: track.title + ' · ' + credit.workId });
      }
      return { kind: 'track', asset: id, title: track.title, durationMs: track.frames / 48 };
    }),
  }));
  const manifest: Manifest = {
    version:'0.1', profile:'self-contained',
    editionId: editionDigest, title: editorial.title, publisher: [...publishers].join(', ') || '—',
    sideCapacityMs: editorial.sideCapacitySeconds * 1000, assets: {}, sides, credits,
  };
  if (Array.isArray(editorial.design)) {
    const art: Design['images'] = {};
    for (const { role, digest, alt } of editorial.design) {
      const path = 'art/' + role + '.png';
      const bytes = entries.get(path)!;
      images.set(role, bytes);
      art[role] = { path, sha256: digest, mediaType: 'image/png', byteLength: bytes.length, alt };
    }
    if (art.cover) {
      const design: Design = { cover:'cover', images:art };
      if (art.spine) design.spine = 'spine';
      if (art['label-A'] && art['label-B']) design.labels = { A:'label-A', B:'label-B' };
      if (art.booklet) design.pages = [{ kind:'artwork', title:editorial.title, text:art.booklet.alt, image:'booklet' }];
      manifest.design = design;
    }
  } else {
    manifest.design = editorial.design;
    for (const [id, image] of Object.entries(editorial.design.images)) images.set(id, entries.get(image.path)!);
  }
  if (manifest.design) manifest.profile = 'illustrated';
  return { ...result, manifest, audio, images, codec };
}
