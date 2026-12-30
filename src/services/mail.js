// The services an app can send its emails through (docs/PARTS.md, "Email"), in the order somebody reads them in: from one's own mailbox
// first, then those that take an address one has confirmed there.
import { BREVO } from './brevo.js'
import { GMAIL } from './gmail.js'
import { PURPOSE } from './letters.js'
import { MAILGUN } from './mailgun.js'
import { OUTLOOK } from './outlook.js'
import { SMTP2GO } from './smtp2go.js'

/** For SCREEN.services. `purpose`: what this app sends, in a sentence or two. */
export const mailServices = (purpose = PURPOSE) => [GMAIL, OUTLOOK, SMTP2GO, BREVO, MAILGUN].map((one) => ({ ...one, purpose }))
