// This function runs in the browser as a serialized expression. Keep its
// dependencies inside the function and its return value free of page data.
export function observeQQMusicAccount() {
  if (window !== window.top || location.origin !== 'https://y.qq.com') return 'blocked';

  const personalProfile = /^\/n\/ryqq(?:_v2)?\/profile(?:\/like\/song)?\/?$/u;
  if (!personalProfile.test(location.pathname) || location.search || location.hash) return 'blocked';

  function isShown(element) {
    if (!element) return false;
    const rectangle = element.getBoundingClientRect();
    return rectangle.width > 0 && rectangle.height > 0 && window.getComputedStyle(element).visibility === 'visible';
  }

  if (isShown(document.querySelector('.mod_profile_unlogin'))) return 'unverified';

  const name = document.querySelector('.mod_profile h1.profile__tit .profile__name');
  const ownerControl = document.querySelector('.mod_profile a.sprite.btn_lock, .mod_profile a.sprite.btn_unlock');
  const profileBody = document.querySelector('.main--profile');
  // The site's profile only renders this privacy control for the owner. Its
  // sprite can have no layout width, even when the profile is fully visible.
  return isShown(name) && Boolean(name.textContent.trim()) && ownerControl?.isConnected && isShown(profileBody)
    ? 'verified'
    : 'unverified';
}
