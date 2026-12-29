-- A grant is for a Kaipu account, which lives in the API's database, so "userId" cannot reference
-- ops' own "user" table (operators only). SQLite cannot drop a foreign key: rebuild the table.
create table "featureGrant_new" ("id" text not null primary key, "userId" text not null, "key" text not null, "source" text not null, "decidedBy" text, "createdAt" date not null);

insert into "featureGrant_new" ("id", "userId", "key", "source", "decidedBy", "createdAt") select "id", "userId", "key", "source", "decidedBy", "createdAt" from "featureGrant";

drop table "featureGrant";

alter table "featureGrant_new" rename to "featureGrant";

create unique index "featureGrant_userId_key_uidx" on "featureGrant" ("userId", "key");
