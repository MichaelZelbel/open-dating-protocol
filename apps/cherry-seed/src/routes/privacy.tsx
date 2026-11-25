import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/LegalPage";
import { OperatorNote } from "@/components/OperatorNote";
import { appName, settings } from "@/config/settings";
import { storageKeyLabel } from "@/lib/storage-key-label";
import { PRIVACY_UPDATED, OPERATOR as O } from "@/lib/legal";

export const Route = createFileRoute("/privacy")({
  head: () => ({ meta: [{ title: `Privacy policy | ${appName()}` }] }),
  component: Privacy,
});

export function Privacy() {
  if (settings().legal === "operator") {
    return (
      <LegalPage title="Privacy policy" updated={PRIVACY_UPDATED}>
        <OperatorNote />
      </LegalPage>
    );
  }
  return (
    <LegalPage title="Privacy policy" updated={PRIVACY_UPDATED}>
      <p>
        This policy explains which personal data is processed when you visit this website, why, on
        what legal basis, and what rights you have. Cherishly uses Open Dating Protocol AT accounts
        for dating profiles. Cherishly prepares a portable account on that service when you create
        your profile. The underlying Spaces service is in alpha and its data may need to be moved or
        recreated as it changes.
      </p>

      <h2>1. Who is responsible</h2>
      <p>
        The controller under the EU General Data Protection Regulation (GDPR) and the UK GDPR is:
        <br />
        {O.name}, {O.street}, {O.city}, {O.country}
        <br />
        Represented by its director, {O.director}
        <br />
        Email: <a href={`mailto:${O.email}`}>{O.email}</a>
      </p>

      <h2>2. Your account and what you share</h2>
      <p>When you make an account, we store:</p>
      <ul>
        <li>your email address, your first name and your age;</li>
        <li>
          your Cherishly sign-in password as a hash held by Supabase (or, if you sign in with a code
          sent by email instead, no password at all). For a portable account that Cherishly creates
          for you, we generate its separate password and recovery key, store them encrypted in
          Supabase, and use them to access the dating profile on your behalf;
        </li>
        <li>
          what you share to be matched: what you are (woman, man, non-binary or your own word), who
          you would like to meet, what you are open to (for example dating, soft swap or same room),
          where, your profile, boundaries and words, what you write about your profile, and the
          names, ages and genders you give for your partners;
        </li>
        <li>your profile pictures and short videos, if you upload them;</li>
        <li>
          your likes and answers, the messages you write in a chat, whether a message came from you
          or your assistant, what your assistant may do, and a short activity log of your profile;
        </li>
        <li>
          the profiles you block, and reports you send (with the conversation they are about);
        </li>
        <li>
          if you make an assistant address, a hash of its key (the key itself is shown to you once
          and not kept).
        </li>
      </ul>
      <p>
        Who you would like to meet and what you are open to says something about your sexual
        orientation and preferences. That is special category data (Art. 9 GDPR), and we store it
        only with your explicit consent, which you give with the tick box when you sign up.
        Cherishly keeps a working matching copy of the preferences and orientation in your Open
        Dating profile. Legal basis: Art. 9 (2) (a) and Art. 6 (1) (a) GDPR; for the account itself,
        Art. 6 (1) (b) GDPR. You can change or remove these details in your profile at any time. If
        Cherishly created your portable account, deleting your Cherishly account removes your source
        dating records from the Space you own and ends Cherishly's access to that account.
      </p>
      <p>
        Ordinary interests are part of your profile in your own Open Dating Space. Optional intimate
        tags and your visibility choices live in a separate Space you own. They start hidden. You
        can share with confirmed Cherishly matches through the eligible apps you both choose, or
        share with eligible Cherishly members who also share theirs. You can change or withdraw that
        visibility in your profile settings. An app may keep tags it already received.
      </p>
      <p>
        <strong>Which apps can use your profile.</strong> Your profile starts on Cherishly only. In
        My profile you can choose other connected Open Dating apps, or share with all connected
        apps. Those apps can read the profile fields in your Space. Changed choices affect future
        access. An app may retain a copy it already received.
      </p>
      <p>
        <strong>Who sees what.</strong> Signed-in members see the profiles that are visible to them
        through the Open Dating Protocol Space, with first names, ages, what each person is,
        pictures and short videos, but never email addresses. A chat is readable only by the two
        profiles in it, from the moment one of them said yes to the other&rsquo;s like. Partners
        with a login of their own see your profile&rsquo;s likes, chats and activity. Blocking stops
        interactions inside Cherishly. An app you allowed to read your Space may still show your
        profile there. If you report someone, Cherishly&rsquo;s support team gets the report by
        email and may read the chat it is about, to look into it; the reported profile is not told
        who reported it.
      </p>
      <p>
        <strong>Where it is kept.</strong> Your source dating profile, pictures and videos are kept
        by your AT account host in a permissioned Open Dating Protocol Space you control. Cherishly
        picks the host for you. A second Open Dating home keeps a copy of your profile, pictures and
        videos as a safeguard in case the main host is ever lost, and you can switch this off in
        your account settings. Your private tags are never copied there in readable form. The
        initial host is pds.opendatingprotocol.com. Cherishly keeps an encrypted credential for
        accounts it creates, a working copy of profile fields and its own likes, chats, safety
        reports and login data in its Supabase database in Frankfurt. Other authorized clients may
        keep their own copies. You stay signed in through sessions kept in your browser&rsquo;s
        local storage (see section 5).
      </p>
      <p>
        <strong>How long.</strong> Cherishly keeps its data until you delete your account, subject
        to reports needed to handle a case. Deleting your Cherishly account removes your dating
        profile and media from your Space and from the second copy, and erases Cherishly's encrypted
        credential. The stored account's identity and email may remain on its host. You can download
        your profile and its recovery file from your account settings at any time. Other clients may
        retain copies they previously received, and backups can take time to expire.
      </p>
      <p>
        <strong>Email.</strong> We send email to confirm your address when you sign up, when you ask
        to set a new password, and, unless you switch them off in your account, when someone likes
        your profile, when you match, and when there is a new chat message (at most one an hour per
        chat). These say who it is from, never what was written. They come from Cherishly,
        no-reply@cherishly.love, through the email service Resend, which receives your address and
        the message for this purpose only. Legal basis: Art. 6 (1) (b) GDPR, as part of the service
        you signed up for. There is no newsletter.
      </p>
      <p>
        <strong>Google and Discord.</strong> You can sign in with Google or Discord instead of a
        password. Then Cherishly receives your email address, your name and the provider&apos;s
        account id for that account. We do not use your picture and post nothing to them, and the
        provider learns that you signed in to Cherishly. Legal basis: Art. 6 (1) (b) GDPR, as part
        of the service you signed up for.
      </p>
      <p>
        The assistant address (the MCP server at /mcp) acts for you when it is given your key.
        Without a key it keeps a private demo session in the server&rsquo;s memory only, dropped
        after two hours without use.
      </p>
      <p>
        <strong>Automatic check.</strong> To keep out ads, scams and minors, the texts of a profile
        are read by an AI service (Anthropic&rsquo;s Claude, reached through OpenRouter) when you
        write or change them. When someone reports a conversation, the messages of the reported side
        of that conversation are read once in the same way. They go only to a provider that neither
        stores them nor trains on them. Nothing else from chats is sent.
      </p>

      <h2>3. What this website does not do</h2>
      <p>
        This site has no contact form, no newsletter, no comments and no advertising. It does not
        use social media plugins, advertising networks or tracking by Google. The fonts are stored
        on this site itself, so loading a page sends nothing to a font service.
      </p>

      <h2>4. Hosting and server logs</h2>
      <p>
        The site is hosted by Lovable Labs AB, Regeringsgatan 25, 111 53 Stockholm, Sweden
        (&ldquo;Lovable&rdquo;), which delivers it through the network of Cloudflare, Inc., 101
        Townsend Street, San Francisco, CA 94107, USA. When you open a page, your browser
        automatically sends data that the servers need to deliver it and keep it secure: your IP
        address, the date and time, the page requested, the referring page, and your browser and
        operating system. This data is used to deliver the site, to find faults and to fend off
        attacks. It is not combined with other data and not used to identify you.
      </p>
      <p>
        Legal basis: Art. 6 (1) (f) GDPR. Our legitimate interest is a website that works and is
        secure. The hosting providers keep these logs only as long as they need them for that
        purpose under their own retention rules.
      </p>

      <h2>5. Cookies, local storage and visitor statistics</h2>
      <p>
        The sign-up, sign-in and password forms use Cloudflare Turnstile to check that a person, not
        a program, is using them; it sets no tracking cookie.
      </p>
      <p>
        These cookies are strictly necessary and are set without asking, as § 25 (2) TDDDG allows:
      </p>
      <ul>
        <li>
          <strong>__cf_bm</strong>, set by Cloudflare for 30 minutes, tells real visitors apart from
          automated bots.
        </li>
        <li>
          <strong>__dpl</strong>, set by Lovable for 24 hours, makes sure every page you open comes
          from the same version of the site.
        </li>
      </ul>
      <p>
        When you sign in, your session is kept in your browser&rsquo;s local storage under the name{" "}
        {storageKeyLabel("cherishly-auth")}: a short-lived sign-in token and the token that renews
        it. It is removed when you sign out. Your cookie choice is kept there too, under{" "}
        {storageKeyLabel("cherishly-consent")}, so we do not have to ask again on every page. While
        you write a profile, the draft is kept there as well, under{" "}
        {storageKeyLabel("cherishly-light-draft")}, and removed when the profile is on. Pictures and
        videos selected while making a profile are kept in this browser's IndexedDB until the
        gallery has saved. If you hide lines on a Together Test result, their answers are kept there
        too, under {storageKeyLabel("cherishly-together-hidden")}, so you can show them again; they
        are never sent. If you choose &ldquo;Keep this result&rdquo; while signed out, the result
        waits there under {storageKeyLabel("cherishly-together-keep")} until you are signed in and
        save it.
      </p>
      <p>
        The Together Test sends nothing to us until you keep a result with your account. Then we
        store its answers, which lines you show and which are private, and the name of your link,
        and nothing else of the test. Anyone with the link sees only the lines you show; private
        lines are never on it. Stopping sharing hides the page, and deleting the result, or your
        account, removes it.
      </p>
      <p>
        If you choose &ldquo;Accept all&rdquo; in the cookie banner and our host&rsquo;s visitor
        statistics run on this site, they count visits. For each page you view they record the page
        address, the page you came from, your browser&rsquo;s identification string, your browser
        language, an approximate country derived from your time zone, and a random session number,
        which may be stored in a cookie named session-id for 30 minutes so that several page views
        count as one visit. We see only totals, such as visitors per day and the most read pages.
        When we last checked, no statistics script loaded and no session-id cookie was set on this
        site, even after &ldquo;Accept all&rdquo;.
      </p>
      <p>
        Legal basis: your consent, Art. 6 (1) (a) GDPR and § 25 (1) TDDDG. If you choose &ldquo;Just
        the essentials&rdquo;, or make no choice, the statistics script is held back: it may neither
        set its cookie nor send anything. You can withdraw your consent at any time with
        &ldquo;Cookie settings&rdquo; at the bottom of every page. Withdrawal is effective for the
        future and deletes the session-id cookie immediately. The full list, with lifetimes, is in
        the <a href="/cookies">cookie policy</a>.
      </p>

      <h2>6. Transfers outside the EU and UK</h2>
      <p>
        Cloudflare, Supabase, Resend, OpenRouter, Anthropic and some of the providers Lovable relies
        on may process data in the USA, even though Cherishly&rsquo;s database itself is in the EU.
        OpenRouter and Anthropic receive only what the automatic check in section 2 sends them. Such
        transfers take place on the basis of the EU-US Data Privacy Framework (and its UK extension)
        or the European Commission&rsquo;s standard contractual clauses.
      </p>

      <h2>7. Your rights</h2>
      <p>You have the right to:</p>
      <ul>
        <li>ask what personal data we hold about you (Art. 15 GDPR)</li>
        <li>have incorrect data corrected (Art. 16 GDPR)</li>
        <li>have your data deleted (Art. 17 GDPR)</li>
        <li>have processing restricted (Art. 18 GDPR)</li>
        <li>receive your data in a portable format (Art. 20 GDPR)</li>
        <li>
          object at any time to processing based on our legitimate interest, for reasons arising
          from your particular situation (Art. 21 GDPR)
        </li>
        <li>withdraw a consent you gave, with effect for the future (Art. 7 (3) GDPR)</li>
        <li>
          complain to a data protection supervisory authority (Art. 77 GDPR), in particular in the
          EU country where you live or work. In the UK this is the Information Commissioner&rsquo;s
          Office (ico.org.uk).
        </li>
      </ul>
      <p>
        To use any of these rights, write to <a href={`mailto:${O.email}`}>{O.email}</a>.
      </p>

      <h2>8. No obligation, and the automatic check</h2>
      <p>
        You are not obliged to provide personal data, but a Cherishly account is needed to browse
        real profiles. Cherishly prepares its portable dating account for you. Matching is
        automatic, in that Browse shows you only profiles that fit both ways, but it decides nothing
        about you: every match needs a yes from the people who were liked.
      </p>
      <p>
        The automatic check of profile texts (section 2) can hold a profile back, so that others do
        not see it. You see the reason on your profile, and you can ask for a person to look at it
        again by writing to <a href={`mailto:${O.email}`}>{O.email}</a>.
      </p>

      <h2>9. Changes to this policy</h2>
      <p>
        We update this policy when the website or the law changes. The date at the top shows the
        current version.
      </p>

      <p>
        See also: <a href="/cookies">Cookie policy</a> | <a href="/impressum">Imprint</a>
      </p>
    </LegalPage>
  );
}
