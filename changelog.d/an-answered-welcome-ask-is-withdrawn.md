### Fixed - a new device admitted to a conversation is not re-added by members who connect later

Its stored request for a Welcome outlived the Add that answered it, so each member connecting afterwards replaced the device's fresh leaf in a new commit; the accepted Add now withdraws it, and only it - each stored request is dated, so a later one survives ([no-holder availability](docs/wiki/protocols/mls-availability-no-holder.md)).
