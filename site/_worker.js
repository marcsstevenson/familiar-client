// SPDX-License-Identifier: MIT OR Apache-2.0
// Send www.familiarclient.com to the bare domain so Google sees one copy of
// each page. Everything else is the static site, served as before.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === 'www.familiarclient.com') {
      url.hostname = 'familiarclient.com';
      return Response.redirect(url.toString(), 301);
    }
    return env.ASSETS.fetch(request);
  },
};
