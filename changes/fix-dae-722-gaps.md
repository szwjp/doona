Fixed

- A dae probe is sent cold, because dae opens a fresh connection for each probe and refuses a warm one with 422.
- Only nodes declared in `config.d/node.dae` can be edited or removed, the module dae's node routes address.
- A new group goes to the module that owns the group section, else `config.d/group.dae`; the outbound mode goes only to the module that owns routing.
- dae group names start with a letter or underscore and `must_` is reserved.
- The group exit and proxy chains are offered only on honk, whose grammar has them.
- dae's share-link schemes match its dialer registrations, and a group or routing write skips a source the structural scanner cannot reproduce.
