export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.hostname === 'www.pigeonai.dev' || url.protocol === 'http:') {
      url.protocol = 'https:'
      url.hostname = 'pigeonai.dev'
      return Response.redirect(url.toString(), 301)
    }
    return env.ASSETS.fetch(request)
  },
}
