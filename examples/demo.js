const gallery = document.querySelector('#gallery');
const insert = document.querySelector('#insert');
insert?.addEventListener('click', () => {
  const image = document.createElement('img');
  image.id = 'second';
  image.alt = 'Second synthetic hillside';
  image.loading = 'lazy';
  image.srcset = '/originals/page-b.png 640w';
  image.sizes = '40vw';
  image.src = '/originals/page-b.png';
  gallery.append(image);
  insert.disabled = true;
});
document.querySelector('#fullscreen')?.addEventListener('click', () => gallery.requestFullscreen());
document.querySelector('#open')?.addEventListener('click', () => document.querySelector('#viewer').showModal());

