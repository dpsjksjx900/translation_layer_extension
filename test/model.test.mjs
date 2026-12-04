import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseManifest, glob, matchUrl, targetMatches, resolveCandidates} from '../src/model.js';
import {objectRect, intersect, layerRect} from '../src/geometry.js';

const minimum = () => ({
  schemaVersion: 1,
  targets: [{id: 'page', url: 'https://example.com/post'}],
  pairs: [{original: {url: 'https://cdn.example.com/file.png'}, layer: 'nested/a.webp'}]
});
const parse = value => parseManifest(JSON.stringify(value));

test('minimal manifest, optional metadata, target-specific pairs and transforms', () => {
  const value = minimum();
  value.targets.push({id: 'alt', urlPattern: 'https://alt.example.com/gallery/*'});
  value.defaults = {fit: 'cover', opacity: .4};
  value.pairs[0].transform = {x: -.1, width: 1.4, rotation: 20, opacity: 0};
  value.pairs[0].targets = ['alt'];
  const result = parse(value);
  assert.equal(result.title, undefined);
  assert.deepEqual(result.defaults, value.defaults);
  assert.deepEqual(result.pairs[0].transform, value.pairs[0].transform);
  assert.deepEqual(result.pairs[0].targets, ['alt']);
});

test('rejects malformed versions, collection rules, invalid transforms and unknown target IDs', () => {
  const mutations = [
    x => { x.schemaVersion = 2; },
    x => { x.pairs[0].original = {index: 1}; },
    x => { x.pairs[0].original = {collection: '.gallery img'}; },
    x => { x.pairs[0].original = {}; },
    x => { x.pairs[0].original = {selector: 'img', ignoreQuery: ['q']}; },
    x => { x.pairs[0].transform = {width: 0}; },
    x => { x.pairs[0].transform = {opacity: 1.1}; },
    x => { x.pairs[0].targets = ['unknown']; },
    x => { x.targets.push(x.targets[0]); },
    x => { x.targets = [{url: 'https://x.example/', urlPattern: 'https://x.example/*'}]; }
  ];
  for (const mutate of mutations) {
    const value = minimum();
    mutate(value);
    assert.throws(() => parse(value));
  }
  assert.throws(() => parseManifest('{'));
});

test('rejects unsafe asset paths and non-HTTP or credential-bearing targets', () => {
  for (const layer of ['../a.png', './a.png', 'a/../../b.png', '%2e%2e/a.png', 'C:/a.png',
    '/a.png', 'a\\b.png', 'a//b.png', 'a.svg', 'https://example.com/a.png']) {
    const manifest = minimum();
    manifest.pairs[0].layer = layer;
    assert.throws(() => parse(manifest), layer);
  }
  for (const url of ['javascript:alert(1)', 'file:///a', 'https://x:pass@example.com/a', 'https://*.example.com/a']) {
    const manifest = minimum();
    manifest.targets[0].url = url;
    assert.throws(() => parse(manifest), url);
  }
});

test('targets match exact URL, explicit wildcard and fragment routes', () => {
  const base = minimum();
  base.targets.push({urlPattern: 'https://example.com/post/*#gallery-*'});
  const [exact, pattern] = parse(base).targets;
  assert.ok(targetMatches(exact, 'https://example.com/post#unrelated'));
  assert.ok(!targetMatches(exact, 'https://example.com/post?a=2'));
  assert.ok(!targetMatches(exact, 'https://other.example.com/post'));
  assert.ok(targetMatches(pattern, 'https://example.com/post/24#gallery-2'));
  assert.ok(!targetMatches(pattern, 'https://example.com/post/24'));
  assert.ok(glob('a**b*c', 'abxc'));
  assert.ok(!glob('a*ab', 'ab'));
});

test('image URL rules combine exact URL, ignored keys, wildcard and filename on one candidate', () => {
  const url = 'https://cdn.example.com/large/story%20one.png?q=5&sig=old';
  const rule = {url, ignoreQuery: ['sig'], filename: 'story one.png', urlPattern: 'https://cdn.example.com/*/story%20one.png?q=*'};
  assert.ok(matchUrl({url}, [url]));
  assert.ok(!matchUrl({url}, [url.replace('old', 'new')]));
  assert.ok(matchUrl(rule, ['https://cdn.example.com/lazy.jpg', url.replace('old', 'new')]));
  assert.ok(!matchUrl(rule, [url.replace('q=5', 'q=2')]));
  assert.ok(!matchUrl({...rule, filename: 'nope.png'}, [url]));
  assert.ok(matchUrl({filename: 'story one.png'}, [url]));
  assert.ok(!matchUrl({filename: 'story one.png'}, ['data:image/png,a']));
});

test('source priority per image, partial coverage and errors allow fallback', async () => {
  const primary = {rank: 0, priority: -50, id: 'primary'};
  const fallback = {rank: 1, priority: 50, id: 'fallback'};
  const load = async candidate => candidate.id;
  assert.equal((await resolveCandidates([primary, fallback], load)).value, 'primary');
  assert.equal((await resolveCandidates([fallback], load)).value, 'fallback');
  const result = await resolveCandidates([primary, fallback], candidate => {
    if (candidate === primary) throw new Error('Corrupt');
    return candidate.id;
  });
  assert.equal(result.value, 'fallback');
  assert.equal(result.decisions[0].reason, 'Corrupt');
});

test('package priority is deterministic and true ties suppress conflicting overlays', async () => {
  const first = {rank: 0, priority: 2}, second = {rank: 0, priority: 1};
  const third = {rank: 1, priority: 9};
  assert.equal((await resolveCandidates([first, second, third], candidate => candidate)).value, first);
  let closed = 0;
  const result = await resolveCandidates([first, {...first}, third], () => ({close: () => closed++}));
  assert.equal(result.value, undefined);
  assert.equal(closed, 2);
  assert.match(result.decisions.at(-1).reason, /ambiguity/i);
});

test('geometry handles contain, cover, fixed offsets, scaling and partial layers', () => {
  const box = {x: 10, y: 20, width: 300, height: 300};
  const natural = {width: 1200, height: 1800};
  assert.deepEqual(objectRect(box, natural, 'contain'), {x: 60, y: 20, width: 200, height: 300});
  assert.deepEqual(objectRect(box, natural, 'contain', 'right 10px bottom 2px'), {x: 100, y: 18, width: 200, height: 300});
  const cover = objectRect(box, natural, 'cover', '50% 75%');
  assert.deepEqual(cover, {x: 10, y: -92.5, width: 300, height: 450});
  assert.deepEqual(intersect(box, cover), box);
  assert.deepEqual(layerRect(cover, {x: -.2, y: .2, width: 1.2, height: .4}),
    {x: -50, y: -2.5, width: 360, height: 180});
  assert.deepEqual(objectRect(box, {width: 40, height: 30}, 'none', 'left top', [2, 2]),
    {x: 10, y: 20, width: 80, height: 60});
});

