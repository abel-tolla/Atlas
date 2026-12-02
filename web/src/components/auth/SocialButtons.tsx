import { oauthSignIn } from '../../lib/auth/actions'

/**
 * "Continue with Google", with the divider that comes after it.
 *
 * Microsoft sign-in is held back for a later release (#50). The colour and the
 * `microsoft` event source stay, because calendar events still come from there.
 */
export function SocialButtons({ from }: { from: string }) {
  return (
    <>
      <div className="social">
        <form action={oauthSignIn.bind(null, 'google', from)}>
          <button className="btn btn--social" data-source="google">
            <span className="source-dot" aria-hidden />
            Continue with Google
          </button>
        </form>
      </div>
      <div className="divider" role="separator">
        or
      </div>
    </>
  )
}
