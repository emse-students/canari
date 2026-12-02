### Fixed - a new device admitted to a conversation is not re-added by members who connect later

A request for a Welcome stored before the device was admitted was answered again by members connecting minutes later, each replacing the device's fresh leaf; the commit gate now refuses an Add the device's seat already answers (`admit_redundant`), the member drops the ask, and a device that lost a group its seat still calls joined demotes its seat to be re-added ([no-holder availability](docs/wiki/protocols/mls-availability-no-holder.md)).
