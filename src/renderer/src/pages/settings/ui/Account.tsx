import type { ReactElement } from 'react'
import { ExternalLink, LogOut } from 'lucide-react'
import { toast } from 'sonner'
import { fileSize } from '@/shared/lib/format'
import { InlineNotice } from '@/shared/ui/feedback/Alert'
import { LoadingState } from '@/shared/ui/feedback/LoadingState'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { Button } from '@/shared/ui/primitives/button'
import { Progress } from '@/shared/ui/primitives/progress'
import { signIn, signOut, useSite } from '@/entities/account/model/account'
import { SettingsPanel, SettingsRow } from '@/entities/settings/ui/Settings'
import { usePublish } from '@/features/publish-build/model/store'
import { PublishDialog } from '@/features/publish-build/ui/PublishDialog'

export function Account(): ReactElement {
  const site = useSite()
  const publishing = usePublish((s) => s.target !== null)
  if (!site) return <LoadingState label="Loading your account" />
  const { account, origin } = site
  const start = (action: 'start' | 'reopen' | 'cancel'): void =>
    void signIn(action).catch((e) =>
      toast.error('Sign-in didn’t work', { description: errorMessage(e) })
    )
  if (!site.signedIn)
    return (
      <>
        <SettingsPanel>
          <SettingsRow title="Not signed in">
            <Button variant="outline" onClick={() => start('start')}>
              <ExternalLink aria-hidden /> Sign in
            </Button>
          </SettingsRow>
        </SettingsPanel>
        <PublishDialog
          name=""
          // Publish has its own while it is open
          open={!!site.signIn && !publishing}
          view={{
            name: 'sign-in',
            signIn: site.signIn,
            onSignIn: start,
            onCancel: () => start('cancel')
          }}
          onClose={() => start('cancel')}
        />
      </>
    )
  return (
    <>
      <SettingsPanel>
        <SettingsRow
          title={
            account?.username ? (
              <span className="flex items-center gap-2.5">
                <span
                  aria-hidden
                  className="grid size-8 shrink-0 place-items-center rounded-full bg-primary-subtle text-sm font-semibold text-primary-text uppercase"
                >
                  {account.username[0]}
                </span>
                {account.username}
              </span>
            ) : (
              'Signed in'
            )
          }
          below={
            site.sessionOnly && (
              <InlineNotice tone="warning">
                You’ll need to sign in again next time, because Windows can’t save your sign-in.
              </InlineNotice>
            )
          }
        >
          <Button asChild variant="outline">
            <a href={`${origin}/account/builds`} target="_blank" rel="noreferrer">
              <ExternalLink aria-hidden /> Your builds
            </a>
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              void signOut().catch((e) =>
                toast.error('Couldn’t sign out', { description: errorMessage(e) })
              )
            }
          >
            <LogOut aria-hidden /> Sign out
          </Button>
        </SettingsRow>
        {account && (
          <SettingsRow
            title="Storage"
            below={
              <Progress
                value={account.storageUsed}
                max={account.storageLimit}
                label={`${fileSize(account.storageUsed)} of ${fileSize(account.storageLimit)} used`}
                showValue
              />
            }
          />
        )}
      </SettingsPanel>
      <p className="text-sm text-fg-muted">If you sign out, your builds stay online.</p>
    </>
  )
}
