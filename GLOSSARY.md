# SignPuddle

SignPuddle lets readers and writers find, create and share SignWriting through Collections.

## Language

**Collection**:
A named set of **Entries** with its own language, geographic scope and access policy. A Collection can be public or private.
_Avoid_: Puddle (except in legacy names), dictionary (unless describing that specific kind of Collection)

**Entry**:
A record in a **Collection** for a sign or passage. It can include searchable spoken-language terms, notes, sources, attribution and media.
_Avoid_: Sign (when referring to the whole record)

**Entry Owner**:
The person who currently owns an **Entry**. With access to read the Collection and any required site privileges, the owner may edit that Entry. Ownership can change while the original author keeps credit.
_Avoid_: Original author, last editor

**Global Account**:
A person's SignWriting account at Login. It keeps the same identity through changes of email or name.
_Avoid_: Email identity

**Community Handle**:
An optional unique name a person chooses for their **Global Account**.
_Avoid_: Display name, historical username

**Legacy Account**:
A SignPuddle 2 account identified by its original username.
_Avoid_: Legacy Identity

**Account Claim**:
The process of proving ownership of a **Legacy Account** and linking it to a **Global Account** in Login. SignPuddle restores rights after Login confirms the claim.
_Avoid_: Account merge

**Legacy Identity**:
The established link between a **Global Account** and an exact historical username from one source. One person may hold several such links.
_Avoid_: Legacy Account, Community Handle

**FSW (Formal SignWriting in ASCII)**:
The canonical written representation of signs and passages in SignPuddle.

**SWU (SignWriting in Unicode)**:
An alternative representation of SignWriting for exchanging signs and passages with other tools.

**UI Catalog**:
The translated interface messages for a locale, with fallback messages when a translation is missing.
_Avoid_: UI Puddle

**Localized Destination**:
A SignPuddle page in a supported interface language, including the selected resources and options. Whether a user can return there may differ between sign-in and renewed authentication.
_Avoid_: Return URL

**Collection Grant**:
A permission SignPuddle assigns to a person for one **Collection**. Its level is view, add, edit, manage or admin.
_Avoid_: User role

**Site Grant**:
A role Login assigns for a site globally or within a country or region. A geographic role alone gives no access to a private **Collection**.
_Avoid_: Site-Scoped Grant

**Collection Write Authorization**:
The final decision on a change to an existing **Collection**, based on current permissions, expected revisions and a valid session.
_Avoid_: Preflight

**Activity Telemetry**:
Daily counts of activity by site, geography and metric that SignPuddle reports to Login.
_Avoid_: User history

**Legacy Redirect**:
A link from an old SignBank bookmark to its corresponding SignPuddle destination, temporary during migration and permanent after cutover.

**Static Export**:
A downloadable snapshot of a public **Collection**. Private Collections offer authorized downloads on demand.
_Avoid_: Backup

**Worker Lease**:
A time-limited claim on an import or export job. Only the current attempt may report progress or complete the job.
_Avoid_: Job timeout
