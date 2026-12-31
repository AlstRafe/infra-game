/* What the commands of LVM say with --help: recorded from lvm2 2.03.11 (Ubuntu 22.04) and 2.03.33 (RHEL 9).
 * A line that begins with < stands only in Ubuntu's, one with > only in RHEL's; "-x|--long Value" is an option;
 * a paragraph that begins with + is shown only by --longhelp. The options a command takes are read from here, too (lvm.js). */
(function (IG) {
  "use strict";
  /** Every field of pvs, vgs and lvs: name|heading|narrowest|kind|what it says; the first line: title|prefix */
  const FIELDS = {
    lv: `Logical Volume|lv_
 lv_uuid|LV UUID|38|s|Unique identifier.
 lv_name|LV|4|s|Name.  LVs created for internal use are enclosed in brackets.
 lv_full_name|LV|4|s|Full name of LV including its VG, namely VG/LV.
 lv_path|Path|0|s|Full pathname for LV. Blank for internal LVs.
 lv_dm_path|DMPath|0|s|Internal device-mapper pathname for LV (in /dev/mapper directory).
 lv_parent|Parent|0|s|For LVs that are components of another LV, the parent LV.
 lv_layout|Layout|10|l|LV layout.
 lv_role|Role|10|l|LV role.
 lv_initial_image_sync|InitImgSync|10|b|Set if mirror/RAID images underwent initial resynchronization.
 lv_image_synced|ImgSynced|10|b|Set if mirror/RAID image is synchronized.
 lv_merging|Merging|10|b|Set if snapshot LV is being merged to origin.
 lv_converting|Converting|0|b|Set if LV is being converted.
 lv_allocation_policy|AllocPol|10|s|LV allocation policy.
 lv_allocation_locked|AllocLock|10|b|Set if LV is locked against allocation changes.
 lv_fixed_minor|FixMin|10|b|Set if LV has fixed minor number assigned.
 lv_skip_activation|SkipAct|15|b|Set if LV is skipped on activation.
>lv_autoactivation|AutoAct|0|b|Set if LV autoactivation is enabled.
 lv_when_full|WhenFull|15|s|For thin pools, behavior when full.
<lv_active|Active|0|s|Active state of the LV.
>lv_active|Active|0|b|Active state of the LV.
 lv_active_locally|ActLocal|10|b|Set if the LV is active locally.
 lv_active_remotely|ActRemote|10|b|Set if the LV is active remotely.
 lv_active_exclusively|ActExcl|10|b|Set if the LV is active exclusively.
 lv_major|Maj|0|n|Persistent major number or -1 if not persistent.
 lv_minor|Min|0|n|Persistent minor number or -1 if not persistent.
 lv_read_ahead|Rahead|0|z|Read ahead setting in current units.
 lv_size|LSize|0|z|Size of LV in current units.
 lv_metadata_size|MSize|0|z|For thin and cache pools, the size of the LV that holds the metadata.
 seg_count|#Seg|0|n|Number of segments in LV.
 origin|Origin|0|s|For snapshots and thins, the origin device of this LV.
 origin_uuid|Origin UUID|38|s|For snapshots and thins, the UUID of origin device of this LV.
 origin_size|OSize|0|z|For snapshots, the size of the origin device of this LV.
 lv_ancestors|Ancestors|0|l|LV ancestors ignoring any stored history of the ancestry chain.
 lv_full_ancestors|FAncestors|0|l|LV ancestors including stored history of the ancestry chain.
 lv_descendants|Descendants|0|l|LV descendants ignoring any stored history of the ancestry chain.
 lv_full_descendants|FDescendants|0|l|LV descendants including stored history of the ancestry chain.
 raid_mismatch_count|Mismatches|0|n|For RAID, number of mismatches found or repaired.
 raid_sync_action|SyncAction|0|s|For RAID, the current synchronization action being performed.
 raid_write_behind|WBehind|0|n|For RAID1, the number of outstanding writes allowed to writemostly devices.
 raid_min_recovery_rate|MinSync|0|n|For RAID1, the minimum recovery I/O load in kiB/sec/disk.
 raid_max_recovery_rate|MaxSync|0|n|For RAID1, the maximum recovery I/O load in kiB/sec/disk.
 raidintegritymode|IntegMode|0|s|The integrity mode
 raidintegrityblocksize|IntegBlkSize|0|n|The integrity block size
 integritymismatches|IntegMismatches|0|n|The number of integrity mismatches.
 move_pv|Move|0|s|For pvmove, Source PV of temporary LV created by pvmove.
 move_pv_uuid|Move UUID|38|s|For pvmove, the UUID of Source PV of temporary LV created by pvmove.
 convert_lv|Convert|0|s|For lvconvert, Name of temporary LV created by lvconvert.
 convert_lv_uuid|Convert UUID|38|s|For lvconvert, UUID of temporary LV created by lvconvert.
<mirror_log|Log|0|s|For mirrors, the LV holding the synchronisation log.
<mirror_log_uuid|Log UUID|38|s|For mirrors, the UUID of the LV holding the synchronisation log.
>mirror_log|Log|0|s|For mirrors, the LV holding the synchronization log.
>mirror_log_uuid|Log UUID|38|s|For mirrors, the UUID of the LV holding the synchronization log.
 data_lv|Data|0|s|For cache/thin/vdo pools, the LV holding the associated data.
 data_lv_uuid|Data UUID|38|s|For cache/thin/vdo pools, the UUID of the LV holding the associated data.
 metadata_lv|Meta|0|s|For cache/thin pools, the LV holding the associated metadata.
 metadata_lv_uuid|Meta UUID|38|s|For cache/thin pools, the UUID of the LV holding the associated metadata.
 pool_lv|Pool|0|s|For cache/thin/vdo volumes, the cache/thin/vdo pool LV for this volume.
 pool_lv_uuid|Pool UUID|38|s|For cache/thin/vdo volumes, the UUID of the cache/thin/vdo pool LV for this volume.
 lv_tags|LV Tags|0|l|Tags, if any.
 lv_profile|LProfile|0|s|Configuration profile attached to this LV.
 lv_lockargs|LLockArgs|0|s|Lock args of the LV used by lvmlockd.
 lv_time|CTime|26|t|Creation time of the LV, if known
 lv_time_removed|RTime|26|t|Removal time of the LV, if known
 lv_host|Host|10|s|Creation host of the LV, if known.
 lv_modules|Modules|0|l|Kernel device-mapper modules required for this LV.
 lv_historical|Historical|0|b|Set if the LV is historical.
>writecache_block_size|WCacheBlkSize|0|n|The writecache block size`,
    info: `Logical Volume Device Info|lv_
 lv_kernel_major|KMaj|0|n|Currently assigned major number or -1 if LV is not active.
 lv_kernel_minor|KMin|0|n|Currently assigned minor number or -1 if LV is not active.
 lv_kernel_read_ahead|KRahead|0|z|Currently-in-use read ahead setting in current units.
 lv_permissions|LPerms|8|s|LV permissions.
 lv_suspended|Suspended|10|b|Set if LV is suspended.
 lv_live_table|LiveTable|20|b|Set if LV has live table present.
 lv_inactive_table|InactiveTable|20|b|Set if LV has inactive table present.
 lv_device_open|DevOpen|10|b|Set if LV device is open.`,
    status: `Logical Volume Device Status|lv_
 data_percent|Data%|6|p|For snapshot, cache and thin pools and volumes, the percentage full if LV is active.
 snap_percent|Snap%|6|p|For snapshots, the percentage full if LV is active.
 metadata_percent|Meta%|6|p|For cache and thin pools, the percentage of metadata full if LV is active.
 copy_percent|Cpy%Sync|0|p|For Cache, RAID, mirrors and pvmove, current percentage in-sync.
 sync_percent|Cpy%Sync|0|p|For Cache, RAID, mirrors and pvmove, current percentage in-sync.
 cache_total_blocks|CacheTotalBlocks|0|n|Total cache blocks.
 cache_used_blocks|CacheUsedBlocks|16|n|Used cache blocks.
 cache_dirty_blocks|CacheDirtyBlocks|0|n|Dirty cache blocks.
 cache_read_hits|CacheReadHits|16|n|Cache read hits.
 cache_read_misses|CacheReadMisses|16|n|Cache read misses.
 cache_write_hits|CacheWriteHits|16|n|Cache write hits.
 cache_write_misses|CacheWriteMisses|0|n|Cache write misses.
 kernel_cache_settings|KCacheSettings|18|l|Cache settings/parameters as set in kernel, including default values (cached segments only).
 kernel_cache_policy|KCachePolicy|18|s|Cache policy used in kernel.
 kernel_metadata_format|KMFmt|0|n|Cache metadata format used in kernel.
 lv_health_status|Health|15|s|LV health status.
 kernel_discards|KDiscards|0|s|For thin pools, how discards are handled in kernel.
 lv_check_needed|CheckNeeded|15|b|For thin pools and cache volumes, whether metadata check is needed.
 lv_merge_failed|MergeFailed|15|b|Set if snapshot merge failed.
 lv_snapshot_invalid|SnapInvalid|15|b|Set if snapshot LV is invalid.
 vdo_operating_mode|VDOOperatingMode|0|s|For vdo pools, its current operating mode.
 vdo_compression_state|VDOCompressionState|0|s|For vdo pools, whether compression is running.
 vdo_index_state|VDOIndexState|0|s|For vdo pools, state of index for deduplication.
 vdo_used_size|VDOUsedSize|0|n|For vdo pools, currently used space.
 vdo_saving_percent|VDOSaving%|0|n|For vdo pools, percentage of saved space.
 writecache_total_blocks|WCacheTotalBlocks|0|n|Total writecache blocks.
 writecache_free_blocks|WCacheFreeBlocks|0|n|Total writecache free blocks.
 writecache_writeback_blocks|WCacheWritebackBlocks|0|n|Total writecache writeback blocks.
 writecache_error|WCacheErrors|0|n|Total writecache errors.`,
    both: `Logical Volume Device Info and Status Combined|lv_
 lv_attr|Attr|0|s|Various attributes - see man page.`,
    label: `Physical Volume Label|pv_
 pv_fmt|Fmt|0|s|Type of metadata.
 pv_uuid|PV UUID|38|s|Unique identifier.
 dev_size|DevSize|0|z|Size of underlying device in current units.
 pv_name|PV|10|s|Name.
<pv_major|Maj|0|s|Device major number.
<pv_minor|Min|0|s|Device minor number.
>pv_major|Maj|0|n|Device major number.
>pv_minor|Min|0|n|Device minor number.
 pv_mda_free|PMdaFree|9|z|Free metadata area space on this device in current units.
 pv_mda_size|PMdaSize|9|z|Size of smallest metadata area on this device in current units.
 pv_ext_vsn|PExtVsn|0|n|PV header extension version.`,
    pv: `Physical Volume|pv_
<pe_start|1st PE|7|n|Offset to the start of data on the underlying device.
>pe_start|1st PE|7|z|Offset to the start of data on the underlying device.
 pv_size|PSize|0|z|Size of PV in current units.
 pv_free|PFree|0|z|Total amount of unallocated space in current units.
 pv_used|Used|0|z|Total amount of allocated space in current units.
 pv_attr|Attr|0|s|Various attributes - see man page.
 pv_allocatable|Allocatable|0|b|Set if this device can be used for allocation.
 pv_exported|Exported|10|b|Set if this device is exported.
 pv_missing|Missing|10|b|Set if this device is missing in system.
 pv_pe_count|PE|3|n|Total number of Physical Extents.
 pv_pe_alloc_count|Alloc|0|n|Total number of allocated Physical Extents.
 pv_tags|PV Tags|0|l|Tags, if any.
 pv_mda_count|#PMda|0|n|Number of metadata areas on this device.
 pv_mda_used_count|#PMdaUse|0|n|Number of metadata areas in use on this device.
 pv_ba_start|BA Start|0|z|Offset to the start of PV Bootloader Area on the underlying device in current units.
 pv_ba_size|BA Size|0|z|Size of PV Bootloader Area in current units.
 pv_in_use|PInUse|0|b|Set if PV is used.
 pv_duplicate|Duplicate|0|b|Set if PV is an unchosen duplicate.
>pv_device_id|DeviceID|0|s|Device ID such as the WWID.
>pv_device_id_type|DeviceIDType|0|s|Type of device ID such as WWID.`,
    vg: `Volume Group|vg_
 vg_fmt|Fmt|0|s|Type of metadata.
 vg_uuid|VG UUID|38|s|Unique identifier.
 vg_name|VG|0|s|Name.
 vg_attr|Attr|5|s|Various attributes - see man page.
 vg_permissions|VPerms|10|s|VG permissions.
 vg_extendable|Extendable|0|b|Set if VG is extendable.
 vg_exported|Exported|10|b|Set if VG is exported.
>vg_autoactivation|AutoAct|0|b|Set if VG autoactivation is enabled.
 vg_partial|Partial|10|b|Set if VG is partial.
 vg_allocation_policy|AllocPol|10|s|VG allocation policy.
 vg_clustered|Clustered|10|b|Set if VG is clustered.
 vg_shared|Shared|7|b|Set if VG is shared.
 vg_size|VSize|0|z|Total size of VG in current units.
 vg_free|VFree|0|z|Total amount of free space in current units.
 vg_sysid|SYS ID|0|s|System ID of the VG indicating which host owns it.
 vg_systemid|System ID|0|s|System ID of the VG indicating which host owns it.
 vg_lock_type|LockType|0|s|Lock type of the VG used by lvmlockd.
 vg_lock_args|VLockArgs|0|s|Lock args of the VG used by lvmlockd.
 vg_extent_size|Ext|0|z|Size of Physical Extents in current units.
 vg_extent_count|#Ext|0|n|Total number of Physical Extents.
 vg_free_count|Free|0|n|Total number of unallocated Physical Extents.
 max_lv|MaxLV|0|n|Maximum number of LVs allowed in VG or 0 if unlimited.
 max_pv|MaxPV|0|n|Maximum number of PVs allowed in VG or 0 if unlimited.
 pv_count|#PV|0|n|Number of PVs in VG.
 vg_missing_pv_count|#PV Missing|0|n|Number of PVs in VG which are missing.
 lv_count|#LV|0|n|Number of LVs.
 snap_count|#SN|0|n|Number of snapshots.
 vg_seqno|Seq|0|n|Revision number of internal metadata.  Incremented whenever it changes.
 vg_tags|VG Tags|0|l|Tags, if any.
 vg_profile|VProfile|0|s|Configuration profile attached to this VG.
 vg_mda_count|#VMda|0|n|Number of metadata areas on this VG.
 vg_mda_used_count|#VMdaUse|0|n|Number of metadata areas in use on this VG.
 vg_mda_free|VMdaFree|9|z|Free metadata area space for this VG in current units.
 vg_mda_size|VMdaSize|9|z|Size of smallest metadata area for this VG in current units.
 vg_mda_copies|#VMdaCps|0|n|Target number of in use metadata areas in the VG.`,
    seg: `Logical Volume Segment|seg_
 segtype|Type|0|s|Type of LV segment.
 stripes|#Str|0|n|Number of stripes or mirror/raid1 legs.
 data_stripes|#DStr|0|n|Number of data stripes or mirror/raid1 legs.
 reshape_len|RSize|0|z|Size of out-of-place reshape space in current units.
 reshape_len_le|RSize|0|n|Size of out-of-place reshape space in logical extents.
 data_copies|#Cpy|0|n|Number of data copies.
 data_offset|DOff|0|n|Data offset on each image device.
 new_data_offset|NOff|0|n|New data offset after any reshape on each image device.
 parity_chunks|#Par|0|n|Number of (rotating) parity chunks.
 stripe_size|Stripe|0|z|For stripes, amount of data placed on one device before switching to the next.
 region_size|Region|0|z|For mirrors/raids, the unit of data per leg when synchronizing devices.
 chunk_size|Chunk|0|z|For snapshots, the unit of data used when tracking changes.
 thin_count|#Thins|0|n|For thin pools, the number of thin volumes in this pool.
 discards|Discards|0|s|For thin pools, how discards are handled.
 cache_metadata_format|CMFmt|0|n|For cache, metadata format in use.
 cache_mode|CacheMode|0|s|For cache, how writes are cached.
 zero|Zero|0|b|For thin pools and volumes, if zeroing is enabled.
 transaction_id|TransId|0|n|For thin pools, the transaction id and creation transaction id for thins.
 thin_id|ThId|0|n|For thin volume, the thin device id.
 seg_start|Start|0|z|Offset within the LV to the start of the segment in current units.
 seg_start_pe|Start|0|n|Offset within the LV to the start of the segment in physical extents.
 seg_size|SSize|0|z|Size of segment in current units.
 seg_size_pe|SSize|0|z|Size of segment in physical extents.
 seg_tags|Seg Tags|0|l|Tags, if any.
 seg_pe_ranges|PE Ranges|0|l|Ranges of Physical Extents of underlying devices in command line format (deprecated, use seg_le_ranges for common format).
 seg_le_ranges|LE Ranges|0|l|Ranges of Logical Extents of underlying devices in command line format.
 seg_metadata_le_ranges|Metadata LE Ranges|0|l|Ranges of Logical Extents of underlying metadata devices in command line format.
 devices|Devices|0|l|Underlying devices used with starting extent numbers.
 metadata_devices|Metadata Devs|0|l|Underlying metadata devices used with starting extent numbers.
 seg_monitor|Monitor|0|s|Dmeventd monitoring status of the segment.
 cache_policy|CachePolicy|0|s|The cache policy (cached segments only).
 cache_settings|CacheSettings|0|l|Cache settings/parameters (cached segments only).
>integrity_settings|IntegSettings|0|l|Integrity settings.
 vdo_compression|VDOCompression|0|b|Set for compressed LV (vdopool).
 vdo_deduplication|VDODeduplication|0|b|Set for deduplicated LV (vdopool).
<vdo_use_metadata_hints|VDOMetadataHints|0|b|Use REQ_SYNC for writes (vdopool).
 vdo_minimum_io_size|VDOMinimumIOSize|0|n|Minimum acceptable IO size (vdopool).
 vdo_block_map_cache_size|VDOBlockMapCacheSize|0|z|Allocated caching size (vdopool).
 vdo_block_map_era_length|VDOBlockMapEraLength|0|n|Speed of cache writes (vdopool).
 vdo_use_sparse_index|VDOSparseIndex|0|b|Sparse indexing (vdopool).
 vdo_index_memory_size|VDOIndexMemorySize|0|z|Allocated indexing memory (vdopool).
 vdo_slab_size|VDOSlabSize|0|z|Increment size for growing (vdopool).
 vdo_ack_threads|VDOAckThreads|0|n|Acknowledging threads (vdopool).
 vdo_bio_threads|VDOBioThreads|0|n|IO submitting threads (vdopool).
 vdo_bio_rotation|VDOBioRotation|0|n|IO enqueue (vdopool).
 vdo_cpu_threads|VDOCPUThreads|0|n|CPU threads for compression and hashing (vdopool).
 vdo_hash_zone_threads|VDOHashZoneThreads|0|n|Threads for subdivide parts (vdopool).
 vdo_logical_threads|VDOLogicalThreads|0|n|Logical threads for subdivide parts (vdopool).
 vdo_physical_threads|VDOPhysicalThreads|0|n|Physical threads for subdivide parts (vdopool).
<vdo_max_discard|VDOMaxDiscard|0|n|Maximum discard size volume can recieve (vdopool).
<vdo_write_policy|VDOWritePolicy|0|s|Specified write policy (vdopool).
>vdo_max_discard|VDOMaxDiscard|0|n|Maximum discard size volume can receive (vdopool).
 vdo_header_size|VDOHeaderSize|0|z|Header size at front of vdopool.
>vdo_use_metadata_hints|VDOMetadataHints|0|b|Deprecated use of REQ_SYNC for writes (vdopool).
>vdo_write_policy|VDOWritePolicy|0|s|Deprecated write policy (vdopool).`,
    pvseg: `Physical Volume Segment|pvseg_
 pvseg_start|Start|0|n|Physical Extent number of start of segment.
 pvseg_size|SSize|0|n|Number of extents in segment.`,
  };
  /** What -S help says after the list of fields */
  const SELECTION = `  Selection operands
  ------------------
    field               - Reporting field.
    number              - Non-negative integer value.
    size                - Floating point value with units, 'm' unit used by default if not specified.
    percent             - Non-negative integer with or without % suffix.
    string              - Characters quoted by ' or " or unquoted.
    string list         - Strings enclosed by [ ] or { } and elements delimited by either
                          "all items must match" or "at least one item must match" operator.
    regular expression  - Characters quoted by ' or " or unquoted.
   
  Reserved values
  ---------------
    -1, unknown, undefined, undef   - Reserved value for undefined numeric value. [number]
    allocatable, yes                -  [unknown]
    allocatable, no                 -  [unknown]
    exported, yes                   -  [unknown]
    exported, no                    -  [unknown]
    missing, yes                    -  [unknown]
    missing, no                     -  [unknown]
    used, in use, yes               -  [unknown]
    used, in use, no                -  [unknown]
    duplicate, yes                  -  [unknown]
    duplicate, no                   -  [unknown]
    extendable, yes                 -  [unknown]
    extendable, no                  -  [unknown]
    exported, yes                   -  [unknown]
    exported, no                    -  [unknown]
    partial, yes                    -  [unknown]
    partial, no                     -  [unknown]
    clustered, yes                  -  [unknown]
    clustered, no                   -  [unknown]
    shared, yes                     -  [unknown]
    shared, no                      -  [unknown]
    writeable, rw, read-write       -  [unknown]
    read-only, r, ro                -  [unknown]
   
  Selection operators
  -------------------
    Comparison operators:
          =~  - Matching regular expression. [regex]
          !~  - Not matching regular expression. [regex]
           =  - Equal to. [number, size, percent, string, string list, time]
          !=  - Not equal to. [number, size, percent, string, string_list, time]
          >=  - Greater than or equal to. [number, size, percent, time]
           >  - Greater than. [number, size, percent, time]
          <=  - Less than or equal to. [number, size, percent, time]
           <  - Less than. [number, size, percent, time]
       since  - Since specified time (same as '>='). [time]
       after  - After specified time (same as '>'). [time]
       until  - Until specified time (same as '<='). [time]
      before  - Before specified time (same as '<'). [time]
   
    Logical and grouping operators:
        &&  - All fields must match
         ,  - All fields must match
        ||  - At least one field must match
         #  - At least one field must match
         !  - Logical negation
         (  - Left parenthesis
         )  - Right parenthesis
         [  - List start
         ]  - List end
         {  - List subset start
         }  - List subset end
   
`;
  IG.lvmHelp = {
    fields: FIELDS,
    selection: SELECTION,
    commands: {
      pvs: `Display information about physical volumes

  pvs
>-A|--allpvs
>-S|--select String
-a|--all
-o|--options String
<-S|--select String
-O|--sort String
--segments
<--aligned
<--binary
--configreport log|vg|lv|pv|pvseg|seg
--foreign
--ignorelockingfailure
--logonly
>--readonly
>--reportformat basic|json|json_std
>--shared
>--units [Number]r|R|h|H|b|B|s|S|k|K|m|M|g|G|t|T|p|P|e|E
>--aligned
>--binary
>--headings none|abbrev|full|0|1|2
--nameprefixes
--noheadings
--nosuffix
<--readonly
<--reportformat basic|json
--rows
--separator String
<--shared
--unbuffered
<--units r|R|h|H|b|B|s|S|k|K|m|M|g|G|t|T|p|P|e|E
--unquoted
	[ COMMON_OPTIONS ]
	[ PV|Tag ... ]`,
      vgs: `Display information about volume groups

  vgs
>-S|--select String
-a|--all
-o|--options String
<-S|--select String
-O|--sort String
<--aligned
<--binary
--configreport log|vg|lv|pv|pvseg|seg
--foreign
--ignorelockingfailure
--logonly
>--readonly
>--reportformat basic|json|json_std
>--shared
>--units [Number]r|R|h|H|b|B|s|S|k|K|m|M|g|G|t|T|p|P|e|E
>--aligned
>--binary
>--headings none|abbrev|full|0|1|2
--nameprefixes
--noheadings
--nosuffix
<--readonly
<--reportformat basic|json
--rows
--separator String
<--shared
--unbuffered
<--units r|R|h|H|b|B|s|S|k|K|m|M|g|G|t|T|p|P|e|E
--unquoted
	[ COMMON_OPTIONS ]
	[ VG|Tag ... ]`,
      lvs: `Display information about logical volumes

  lvs
-H|--history
>-S|--select String
-a|--all
-o|--options String
<-S|--select String
-O|--sort String
--segments
<--aligned
<--binary
--configreport log|vg|lv|pv|pvseg|seg
--foreign
--ignorelockingfailure
--logonly
>--readonly
>--reportformat basic|json|json_std
>--shared
>--units [Number]r|R|h|H|b|B|s|S|k|K|m|M|g|G|t|T|p|P|e|E
>--aligned
>--binary
>--headings none|abbrev|full|0|1|2
--nameprefixes
--noheadings
--nosuffix
<--readonly
<--reportformat basic|json
--rows
--separator String
<--shared
--unbuffered
<--units r|R|h|H|b|B|s|S|k|K|m|M|g|G|t|T|p|P|e|E
--unquoted
	[ COMMON_OPTIONS ]
	[ VG|LV|Tag ... ]`,
      pvscan: `List all physical volumes

  Display PV information.
  pvscan
-e|--exported
-n|--novolumegroup
-s|--short
-u|--uuid
>-A|--allpvs
>--ignorelockingfailure
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]

<  Autoactivate a VG when all PVs are online.
<  pvscan --cache
<-a|--activate ay
>  Record that a PV is online or offline.
>  pvscan    --cache
-j|--major Number
>--ignorelockingfailure
>--reportformat basic|json|json_std
--minor Number
--noudevsync
	[ COMMON_OPTIONS ]
	[ String|PV ... ]

<  Common options for command:
>  Record that a PV is online and autoactivate the VG if complete.
>  pvscan    --cache -a|--activate ay
>-j|--major Number
--ignorelockingfailure
<--reportformat basic|json
>--reportformat basic|json|json_std
>--minor Number
>--noudevsync
>--autoactivation String
>	[ COMMON_OPTIONS ]
>	[ String|PV ... ]
>
>  Record that a PV is online and list the VG using the PV.
>  pvscan    --cache    --listvg PV
>--ignorelockingfailure
>--checkcomplete
>--vgonline
>--udevoutput
>--autoactivation String
>	[ COMMON_OPTIONS ]
>
>  Record that a PV is online and list LVs using the PV.
>  pvscan    --cache    --listlvs PV
>--ignorelockingfailure
>--checkcomplete
>--vgonline
>	[ COMMON_OPTIONS ]
>
>  List LVs using the PV.
>  pvscan    --listlvs PV
>	[ COMMON_OPTIONS ]
>
>  List the VG using the PV.
>  pvscan    --listvg PV
>	[ COMMON_OPTIONS ]`,
      vgscan: `Search for all volume groups

  vgscan
--ignorelockingfailure
--mknodes
--notifydbus
<--reportformat basic|json
>--refresh
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]`,
      lvscan: `List all logical volumes in all volume groups

  lvscan
-a|--all
-b|--blockdevice
--ignorelockingfailure
--readonly
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]`,
      pvdisplay: `Display various attributes of physical volume(s)

  pvdisplay
>-m|--maps
>-s|--short
>	[ COMMON_OPTIONS ]
>	[ PV|Tag ... ]
>
>  Display output in columns like pvs.
>  pvdisplay -C|--columns
-a|--all
<-c|--colon
<-C|--columns
<-m|--maps
-o|--options String
<-S|--select String
<-s|--short
-O|--sort String
--aligned
--binary
>--headings none|abbrev|full|0|1|2
>--nameprefixes
>--noheadings
>--nosuffix
>--rows
>--separator String
>--unbuffered
>--unquoted
>	[ COMMON_OPTIONS ]
>	[ PV|Tag ... ]
>
>  Generate colon separated output.
>  pvdisplay -c|--colon
>	[ COMMON_OPTIONS ]
>	[ PV|Tag ... ]
>
>  Common options for command:
>-S|--select String
--configreport log|vg|lv|pv|pvseg|seg
--foreign
--ignorelockingfailure
--logonly
<--noheadings
<--nosuffix
--readonly
<--reportformat basic|json
<--separator String
>--reportformat basic|json|json_std
>--segments
--shared
<--unbuffered
<--units r|R|h|H|b|B|s|S|k|K|m|M|g|G|t|T|p|P|e|E
<	[ COMMON_OPTIONS ]
<	[ PV|Tag ... ]
>--units [Number]r|R|h|H|b|B|s|S|k|K|m|M|g|G|t|T|p|P|e|E`,
      vgdisplay: `Display volume group information

  vgdisplay
>-s|--short
-A|--activevolumegroups
<-c|--colon
<-C|--columns
>	[ COMMON_OPTIONS ]
>	[ VG|Tag ... ]
>
>  Display output in columns like vgs.
>  vgdisplay -C|--columns
>-a|--all
-o|--options String
<-S|--select String
<-s|--short
-O|--sort String
--aligned
--binary
>--headings none|abbrev|full|0|1|2
>--nameprefixes
>--noheadings
>--nosuffix
>--rows
>--separator String
>--unbuffered
>--unquoted
>	[ COMMON_OPTIONS ]
>	[ VG|Tag ... ]
>
>  Generate colon separated output.
>  vgdisplay -c|--colon
>-A|--activevolumegroups
>	[ COMMON_OPTIONS ]
>	[ VG|Tag ... ]
>
>  Common options for command:
>-S|--select String
--configreport log|vg|lv|pv|pvseg|seg
--foreign
--ignorelockingfailure
--logonly
<--noheadings
<--nosuffix
--readonly
<--reportformat basic|json
>--reportformat basic|json|json_std
--shared
<--separator String
<--unbuffered
<--units r|R|h|H|b|B|s|S|k|K|m|M|g|G|t|T|p|P|e|E
<	[ COMMON_OPTIONS ]
<	[ VG|Tag ... ]
>--units [Number]r|R|h|H|b|B|s|S|k|K|m|M|g|G|t|T|p|P|e|E`,
      lvdisplay: `Display information about a logical volume

  lvdisplay
<-a|--all
<-c|--colon
<-C|--columns
<-H|--history
-m|--maps
>	[ COMMON_OPTIONS ]
>	[ VG|LV|Tag ... ]
>
>  Display output in columns like lvs.
>  lvdisplay -C|--columns
-o|--options String
-O|--sort String
<-S|--select String
--aligned
--binary
>--headings none|abbrev|full|0|1|2
>--nameprefixes
>--noheadings
>--nosuffix
>--rows
>--separator String
>--unbuffered
>--unquoted
>	[ COMMON_OPTIONS ]
>	[ VG|LV|Tag ... ]
>
>  Generate colon separated output.
>  lvdisplay -c|--colon
>	[ COMMON_OPTIONS ]
>	[ VG|LV|Tag ... ]
>
>  Common options for command:
>-a|--all
>-H|--history
>-S|--select String
--configreport log|vg|lv|pv|pvseg|seg
--foreign
--ignorelockingfailure
--logonly
<--noheadings
<--nosuffix
--readonly
<--reportformat basic|json
>--reportformat basic|json|json_std
--segments
<--separator String
--shared
<--unbuffered
<--units r|R|h|H|b|B|s|S|k|K|m|M|g|G|t|T|p|P|e|E
<	[ COMMON_OPTIONS ]
<	[ VG|LV|Tag ... ]
>--units [Number]r|R|h|H|b|B|s|S|k|K|m|M|g|G|t|T|p|P|e|E`,
      pvcreate: `Initialize physical volume(s) for use by LVM

  pvcreate PV ...
-f|--force
-M|--metadatatype lvm2
-u|--uuid String
-Z|--zero y|n
--dataalignment Size[k|UNIT]
--dataalignmentoffset Size[k|UNIT]
--bootloaderareasize Size[m|UNIT]
--labelsector Number
--pvmetadatacopies 0|1|2
--metadatasize Size[m|UNIT]
--metadataignore y|n
--norestorefile
--setphysicalvolumesize Size[m|UNIT]
<--reportformat basic|json
>--reportformat basic|json|json_std
--restorefile String
	[ COMMON_OPTIONS ]`,
      pvremove: `Remove LVM label(s) from physical volume(s)

  pvremove PV ...
-f|--force
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]`,
      pvchange: `Change attributes of physical volume(s)

  Change properties of all PVs.
  pvchange -a|--all
	( -x|--allocatable y|n,
	  -u|--uuid,
	     --addtag Tag,
	     --deltag Tag,
	     --metadataignore y|n )

	[ COMMON_OPTIONS ]

  Change properties of specified PVs.
  pvchange
	( -x|--allocatable y|n,
	  -u|--uuid,
	     --addtag Tag,
	     --deltag Tag,
	     --metadataignore y|n )
	 PV|Select ...
-S|--select String
	[ COMMON_OPTIONS ]

  Common options for command:
-A|--autobackup y|n
-f|--force
<-u|--uuid
<--reportformat basic|json
>--reportformat basic|json|json_std`,
      pvresize: `Resize physical volume(s)

  pvresize PV ...
>-A|--autobackup y|n
--setphysicalvolumesize Size[m|UNIT]
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]`,
      pvmove: `Move extents from one physical volume to another

  Move PV extents.
  pvmove PV
-A|--autobackup y|n
-n|--name LV
--alloc contiguous|cling|cling_by_tags|normal|anywhere|inherit
--atomic
--noudevsync
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Continue or abort existing pvmove operations.
  pvmove
	[ COMMON_OPTIONS ]

  Common options for command:
-b|--background
-i|--interval Number
--abort`,
      pvck: `Check metadata on physical volumes

  Check for metadata on a device
  pvck PV ...
	[ COMMON_OPTIONS ]

  Check and print LVM headers and metadata on a device
<  pvck --dump headers|metadata|metadata_all|metadata_search PV
>  pvck    --dump headers|metadata|metadata_all|metadata_search PV
-f|--file String
--settings String
--pvmetadatacopies 0|1|2
	[ COMMON_OPTIONS ]

  Repair LVM headers or metadata on a device
<  pvck --repairtype pv_header|metadata|label_header PV
>  pvck    --repairtype pv_header|metadata|label_header PV
-f|--file String
--settings String
	[ COMMON_OPTIONS ]

  Repair LVM headers and metadata on a device
<  pvck --repair -f|--file String PV
>  pvck    --repair -f|--file String PV
--settings String
	[ COMMON_OPTIONS ]

  Common options for command:
--labelsector Number`,
      vgcreate: `Create a volume group

  vgcreate VG_new PV ...
-A|--autobackup y|n
-c|--clustered y|n
-l|--maxlogicalvolumes Number
-p|--maxphysicalvolumes Number
-M|--metadatatype lvm2
-s|--physicalextentsize Size[m|UNIT]
-f|--force
-Z|--zero y|n
--addtag Tag
--alloc contiguous|cling|cling_by_tags|normal|anywhere|inherit
--metadataprofile String
--labelsector Number
--metadatasize Size[m|UNIT]
--pvmetadatacopies 0|1|2
--vgmetadatacopies all|unmanaged|Number
<--reportformat basic|json
>--reportformat basic|json|json_std
--dataalignment Size[k|UNIT]
--dataalignmentoffset Size[k|UNIT]
--shared
--systemid String
--locktype sanlock|dlm|none
>--setautoactivation y|n
	[ COMMON_OPTIONS ]`,
      vgextend: `Add physical volumes to a volume group

  vgextend VG PV ...
-A|--autobackup y|n
-f|--force
-Z|--zero y|n
-M|--metadatatype lvm2
--labelsector Number
--metadatasize Size[m|UNIT]
--pvmetadatacopies 0|1|2
--metadataignore y|n
--dataalignment Size[k|UNIT]
--dataalignmentoffset Size[k|UNIT]
<--reportformat basic|json
>--reportformat basic|json|json_std
--restoremissing
	[ COMMON_OPTIONS ]`,
      vgreduce: `Remove physical volume(s) from a volume group

  Remove a PV from a VG.
  vgreduce VG PV ...
	[ COMMON_OPTIONS ]

  Remove all unused PVs from a VG.
  vgreduce -a|--all VG
	[ COMMON_OPTIONS ]

  Remove all missing PVs from a VG.
<  vgreduce --removemissing VG
>  vgreduce    --removemissing VG
--mirrorsonly
	[ COMMON_OPTIONS ]

  Common options for command:
-A|--autobackup y|n
-f|--force
<--reportformat basic|json
>--reportformat basic|json|json_std`,
      vgremove: `Remove volume group(s)

  vgremove VG|Tag|Select ...
-f|--force
-S|--select String
--noudevsync
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]`,
      vgrename: `Rename a volume group

  Rename a VG.
  vgrename VG VG_new
	[ COMMON_OPTIONS ]

  Rename a VG by specifying the VG UUID.
  vgrename String VG_new
	[ COMMON_OPTIONS ]

  Common options for command:
-A|--autobackup y|n
-f|--force
<--reportformat basic|json
>--reportformat basic|json|json_std`,
      vgchange: `Change volume group attributes

<  Change a general VG attribute. 
<  For options listed in parentheses, any one is 
>  Change a general VG attribute.
>  For options listed in parentheses, any one is
  required, after which the others are optional.
  vgchange
	( -l|--logicalvolume Number,
	  -p|--maxphysicalvolumes Number,
	  -u|--uuid,
	  -s|--physicalextentsize Size[m|UNIT],
	  -x|--resizeable y|n,
	     --addtag Tag,
	     --deltag Tag,
	     --alloc contiguous|cling|cling_by_tags|normal|anywhere|inherit,
	     --pvmetadatacopies 0|1|2,
	     --vgmetadatacopies all|unmanaged|Number,
<	     --profile String,
	     --detachprofile,
<	     --metadataprofile String )
>	     --metadataprofile String,
>	     --setautoactivation y|n )

-A|--autobackup y|n
-S|--select String
-f|--force
--poll y|n
--ignoremonitoring
--noudevsync
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]
	[ VG|Tag|Select ... ]

  Start or stop monitoring LVs from dmeventd.
<  vgchange --monitor y|n
>  vgchange    --monitor y|n
-A|--autobackup y|n
-S|--select String
-f|--force
--sysinit
--ignorelockingfailure
--poll y|n
--ignoremonitoring
--noudevsync
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]
	[ VG|Tag|Select ... ]

  Start or stop processing LV conversions.
<  vgchange --poll y|n
>  vgchange    --poll y|n
-A|--autobackup y|n
-S|--select String
-f|--force
--ignorelockingfailure
--ignoremonitoring
--noudevsync
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]
	[ VG|Tag|Select ... ]

  Activate or deactivate LVs.
  vgchange -a|--activate y|n|ay
-K|--ignoreactivationskip
-P|--partial
-A|--autobackup y|n
-S|--select String
-f|--force
--activationmode partial|degraded|complete
--sysinit
--readonly
--ignorelockingfailure
--monitor y|n
--poll y|n
>--autoactivation String
--ignoremonitoring
--noudevsync
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]
	[ VG|Tag|Select ... ]

  Reactivate LVs using the latest metadata.
<  vgchange --refresh
>  vgchange    --refresh
-A|--autobackup y|n
-S|--select String
-f|--force
--sysinit
--ignorelockingfailure
--poll y|n
--ignoremonitoring
--noudevsync
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]
	[ VG|Tag|Select ... ]

  Change the system ID of a VG.
<  vgchange --systemid String VG
>  vgchange    --systemid String VG|Tag|Select
>-S|--select String
>--majoritypvs
	[ COMMON_OPTIONS ]

  Start the lockspace of a shared VG in lvmlockd.
<  vgchange --lockstart
>  vgchange    --lockstart
-S|--select String
	[ COMMON_OPTIONS ]
	[ VG|Tag|Select ... ]

  Stop the lockspace of a shared VG in lvmlockd.
<  vgchange --lockstop
>  vgchange    --lockstop
-S|--select String
	[ COMMON_OPTIONS ]
	[ VG|Tag|Select ... ]

  Change the lock type for a shared VG.
<  vgchange --locktype sanlock|dlm|none VG
>  vgchange    --locktype sanlock|dlm|none VG
	[ COMMON_OPTIONS ]
<
<  Common options for command:`,
      vgck: `Check the consistency of volume group(s)

  Read and display information about a VG.
  vgck
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]
	[ VG|Tag ... ]

  Rewrite VG metadata to correct problems.
<  vgck --updatemetadata VG
>  vgck    --updatemetadata VG
	[ COMMON_OPTIONS ]
<
<  Common options for command:`,
      vgcfgbackup: `Backup volume group configuration(s)

  vgcfgbackup
-f|--file String
--foreign
--ignorelockingfailure
--readonly
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]
	[ VG ... ]`,
      vgcfgrestore: `Restore volume group configuration

  Restore VG metadata from last backup.
  vgcfgrestore VG
	[ COMMON_OPTIONS ]

  Restore VG metadata from specified file.
  vgcfgrestore -f|--file String VG
	[ COMMON_OPTIONS ]

  List all VG metadata backups.
  vgcfgrestore -l|--list VG
	[ COMMON_OPTIONS ]

  List one VG metadata backup file.
  vgcfgrestore -l|--list -f|--file String
	[ COMMON_OPTIONS ]
	[ VG ]

  Common options for command:
-M|--metadatatype lvm2
--force`,
      vgexport: `Unregister volume group(s) from the system

  Export specified VGs.
  vgexport VG|Tag|Select ...
-S|--select String
	[ COMMON_OPTIONS ]

  Export all VGs.
  vgexport -a|--all
	[ COMMON_OPTIONS ]

  Common options for command:
<--reportformat basic|json
>--reportformat basic|json|json_std`,
      vgimport: `Register exported volume group with system

  Import specified VGs.
  vgimport VG|Tag|Select ...
-S|--select String
	[ COMMON_OPTIONS ]

  Import all VGs.
  vgimport -a|--all
	[ COMMON_OPTIONS ]

  Common options for command:
-f|--force
<--reportformat basic|json
>--reportformat basic|json|json_std`,
      vgmerge: `Merge volume groups

  vgmerge VG VG
-A|--autobackup y|n
-l|--list
>--poolmetadataspare y|n
	[ COMMON_OPTIONS ]`,
      vgsplit: `Move physical volumes into a new or existing volume group

  Split a VG by specified PVs.
  vgsplit VG VG PV ...
	[ COMMON_OPTIONS ]

  Split a VG by PVs in a specified LV.
  vgsplit -n|--name LV VG VG
	[ COMMON_OPTIONS ]

  Common options for command:
-A|--autobackup y|n
-l|--maxlogicalvolumes Number
-M|--metadatatype lvm2
-p|--maxphysicalvolumes Number
--alloc contiguous|cling|cling_by_tags|normal|anywhere|inherit
>--poolmetadataspare y|n
--vgmetadatacopies all|unmanaged|Number`,
      vgmknodes: `Create the special files for volume group devices in /dev

  vgmknodes
--ignorelockingfailure
--refresh
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]
	[ VG|LV|Tag ... ]`,
      vgimportclone: `Import a VG from cloned PVs

  vgimportclone PV ...
-n|--basevgname VG
-i|--import
>--importdevices
	[ COMMON_OPTIONS ]`,
      lvcreate: `Create a logical volume

+  Create an LV that returns errors when used.
<  lvcreate --type error -L|--size Size[m|UNIT] VG
>  lvcreate    --type error -L|--size Size[m|UNIT] VG
-l|--extents Number[PERCENT]
	[ COMMON_OPTIONS ]

+  Create an LV that returns zeros when read.
<  lvcreate --type zero -L|--size Size[m|UNIT] VG
>  lvcreate    --type zero -L|--size Size[m|UNIT] VG
-l|--extents Number[PERCENT]
	[ COMMON_OPTIONS ]

+  Create a linear LV.
<  lvcreate --type linear -L|--size Size[m|UNIT] VG
>  lvcreate    --type linear -L|--size Size[m|UNIT] VG
-l|--extents Number[PERCENT]
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Create a linear LV.
  lvcreate -L|--size Size[m|UNIT] VG
>	[ --type linear ] (implied)
-l|--extents Number[PERCENT]
<--type linear
	[ COMMON_OPTIONS ]
	[ PV ... ]

+  Create a striped LV (also see lvcreate --stripes).
<  lvcreate --type striped -L|--size Size[m|UNIT] VG
>  lvcreate    --type striped -L|--size Size[m|UNIT] VG
-l|--extents Number[PERCENT]
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
	[ COMMON_OPTIONS ]
	[ PV ... ]

<  Create a striped LV (infers --type striped).
>  Create a striped LV.
  lvcreate -i|--stripes Number -L|--size Size[m|UNIT] VG
>	[ --type striped ] (implied)
-l|--extents Number[PERCENT]
-I|--stripesize Size[k|UNIT]
	[ COMMON_OPTIONS ]
	[ PV ... ]

+  Create a mirror LV (also see --type raid1).
<  lvcreate --type mirror -L|--size Size[m|UNIT] VG
>  lvcreate    --type mirror -L|--size Size[m|UNIT] VG
-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
-m|--mirrors Number
-R|--regionsize Size[m|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
--mirrorlog core|disk
	[ COMMON_OPTIONS ]
	[ PV ... ]

<  Create a raid1 or mirror LV (infers --type raid1|mirror).
>  Create a raid1 or mirror LV.
>  Implicit type is defined by lvm.conf global/mirror_segtype_default.
  lvcreate -m|--mirrors Number -L|--size Size[m|UNIT] VG
>	[ --type raid1|mirror ] (implied)
-l|--extents Number[PERCENT]
>-I|--stripesize Size[k|UNIT]
-R|--regionsize Size[m|UNIT]
--mirrorlog core|disk
--minrecoveryrate Size[k|UNIT]
--maxrecoveryrate Size[k|UNIT]
>--raidintegrity y|n
>--raidintegritymode String
>--raidintegrityblocksize Number
>--integritysettings String
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Create a raid LV (a specific raid level must be used, e.g. raid1).
<  lvcreate --type raid -L|--size Size[m|UNIT] VG
>  lvcreate    --type raid -L|--size Size[m|UNIT] VG
-l|--extents Number[PERCENT]
-m|--mirrors Number
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
-R|--regionsize Size[m|UNIT]
--minrecoveryrate Size[k|UNIT]
--maxrecoveryrate Size[k|UNIT]
--raidintegrity y|n
--raidintegritymode String
--raidintegrityblocksize Number
>--integritysettings String
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Create a raid10 LV.
  lvcreate -m|--mirrors Number -i|--stripes Number -L|--size Size[m|UNIT] VG
>	[ --type raid10 ] (implied)
-l|--extents Number[PERCENT]
-I|--stripesize Size[k|UNIT]
-R|--regionsize Size[m|UNIT]
--minrecoveryrate Size[k|UNIT]
--maxrecoveryrate Size[k|UNIT]
>--raidintegrity y|n
>--raidintegritymode String
>--raidintegrityblocksize Number
>--integritysettings String
	[ COMMON_OPTIONS ]
	[ PV ... ]

<+  Create a COW snapshot LV of an origin LV 
>+  Create a COW snapshot LV of an origin LV
  (also see --snapshot).
<  lvcreate --type snapshot -L|--size Size[m|UNIT] LV
>  lvcreate    --type snapshot -L|--size Size[m|UNIT] LV
-l|--extents Number[PERCENT]
-s|--snapshot
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
-c|--chunksize Size[k|UNIT]
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Create a COW snapshot LV of an origin LV.
  lvcreate -s|--snapshot -L|--size Size[m|UNIT] LV
>	[ --type snapshot ] (implied)
-l|--extents Number[PERCENT]
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
-c|--chunksize Size[k|UNIT]
<--type snapshot
	[ COMMON_OPTIONS ]
	[ PV ... ]

<+  Create a sparse COW snapshot LV of a virtual origin LV 
>+  Create a sparse COW snapshot LV of a virtual origin LV
  (also see --snapshot).
<  lvcreate --type snapshot -L|--size Size[m|UNIT] -V|--virtualsize Size[m|UNIT] VG
>  lvcreate    --type snapshot -L|--size Size[m|UNIT] -V|--virtualsize Size[m|UNIT] VG
-l|--extents Number[PERCENT]
-s|--snapshot
-c|--chunksize Size[k|UNIT]
	[ COMMON_OPTIONS ]
	[ PV ... ]

<+  Create a sparse COW snapshot LV of a virtual origin LV.
<  lvcreate -s|--snapshot -L|--size Size[m|UNIT] -V|--virtualsize Size[m|UNIT] VG
>  Create a thin pool.
>  lvcreate    --type thin-pool -L|--size Size[m|UNIT] VG
-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
>-T|--thin
-c|--chunksize Size[k|UNIT]
<--type snapshot
>--thinpool LV_new
>--discards passdown|nopassdown|ignore
>--errorwhenfull y|n
>--pooldatavdo y|n
>--compression y|n
>--deduplication y|n
>--vdosettings String
>--poolmetadatasize Size[m|UNIT]
>--poolmetadataspare y|n
	[ COMMON_OPTIONS ]
	[ PV ... ]

<  Create a thin pool.
<  lvcreate --type thin-pool -L|--size Size[m|UNIT] VG
>+  Create a thin pool.
>  lvcreate -T|--thin -L|--size Size[m|UNIT] VG
>	[ --type thin-pool ] (implied)
-l|--extents Number[PERCENT]
<-c|--chunksize Size[k|UNIT]
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
<--thinpool LV_new
>-c|--chunksize Size[k|UNIT]
>--discards passdown|nopassdown|ignore
>--errorwhenfull y|n
>--pooldatavdo y|n
>--compression y|n
>--deduplication y|n
>--vdosettings String
--poolmetadatasize Size[m|UNIT]
--poolmetadataspare y|n
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
	[ COMMON_OPTIONS ]
	[ PV ... ]

<+  Create a thin pool (infers --type thin-pool).
<  lvcreate -T|--thin -L|--size Size[m|UNIT] VG
>+  Create a thin pool named in --thinpool.
>  lvcreate -L|--size Size[m|UNIT]    --thinpool LV_new VG
>	[ --type thin-pool ] (implied)
-l|--extents Number[PERCENT]
<-c|--chunksize Size[k|UNIT]
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
<--type thin-pool
>-T|--thin
>-c|--chunksize Size[k|UNIT]
>--discards passdown|nopassdown|ignore
>--errorwhenfull y|n
>--pooldatavdo y|n
>--compression y|n
>--deduplication y|n
>--vdosettings String
--poolmetadatasize Size[m|UNIT]
--poolmetadataspare y|n
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<+  Create a thin pool named by the --thinpool arg 
<  (infers --type thin-pool).
<  lvcreate -L|--size Size[m|UNIT] --thinpool LV_new VG
<-l|--extents Number[PERCENT]
<-T|--thin
<-c|--chunksize Size[k|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--type thin-pool
<--poolmetadatasize Size[m|UNIT]
<--poolmetadataspare y|n
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Create a cache pool.
<  lvcreate --type cache-pool -L|--size Size[m|UNIT] VG
>  lvcreate    --type cache-pool -L|--size Size[m|UNIT] VG
-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
-H|--cache
-c|--chunksize Size[k|UNIT]
>--cachemode writethrough|writeback|passthrough
>--cachepolicy String
>--cachesettings String
>--cachemetadataformat auto|1|2
--poolmetadatasize Size[m|UNIT]
--poolmetadataspare y|n
>	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>+  Create a cache pool named by the --cachepool arg
>  (variant, uses --cachepool in place of --name).
>  lvcreate    --type cache-pool -L|--size Size[m|UNIT]    --cachepool LV_new VG
>-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
>-H|--cache
>-c|--chunksize Size[k|UNIT]
>--cachemode writethrough|writeback|passthrough
>--cachepolicy String
>--cachesettings String
>--cachemetadataformat auto|1|2
>--poolmetadatasize Size[m|UNIT]
>--poolmetadataspare y|n
>	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>+  Create a thin LV in a thin pool.
>  lvcreate    --type thin -V|--virtualsize Size[m|UNIT]    --thinpool LV VG
>-T|--thin
>	[ COMMON_OPTIONS ]
>
>+  Create a thin LV in a thin pool named in the first arg
>  (variant, also see --thinpool for naming pool).
>  lvcreate    --type thin -V|--virtualsize Size[m|UNIT] LV
>-T|--thin
>	[ COMMON_OPTIONS ]
>
>  Create a thin LV in a thin pool.
>  lvcreate -V|--virtualsize Size[m|UNIT]    --thinpool LV VG
>	[ --type thin ] (implied)
>-T|--thin
>	[ COMMON_OPTIONS ]
>
>+  Create a thin LV in the thin pool named in the first arg
>  (also see --thinpool for naming pool.)
>  lvcreate -V|--virtualsize Size[m|UNIT] LV
>	[ --type thin ] (implied)
>-T|--thin
>	[ COMMON_OPTIONS ]
>
>+  Create a thin LV that is a snapshot of an existing thin LV.
>  lvcreate    --type thin LV
>-T|--thin
>-s|--snapshot
>	[ COMMON_OPTIONS ]
>
>+  Create a thin LV that is a snapshot of an existing thin LV.
>  lvcreate -T|--thin LV
>	[ --type thin ] (implied)
>-s|--snapshot
>	[ COMMON_OPTIONS ]
>
>  Create a thin LV that is a snapshot of an existing thin LV.
>  lvcreate -s|--snapshot LV
>	[ --type thin ] (implied)
>	[ COMMON_OPTIONS ]
>
>  Create a thin LV that is a snapshot of an external origin LV.
>  lvcreate    --type thin    --thinpool LV LV
>-T|--thin
>	[ COMMON_OPTIONS ]
>
>+  Create a thin LV that is a snapshot of an external origin LV.
>  lvcreate -s|--snapshot    --thinpool LV LV
>	[ --type thin ] (implied)
>	[ COMMON_OPTIONS ]
>
>  Create a LV that returns VDO when used.
>  lvcreate    --type vdo -L|--size Size[m|UNIT] VG
>-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
>-V|--virtualsize Size[m|UNIT]
>--vdo
>--vdopool LV_new
>--compression y|n
>--deduplication y|n
>--vdosettings String
>	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>+  Create a VDO LV with VDO pool.
>  lvcreate    --vdo -L|--size Size[m|UNIT] VG
>	[ --type vdo ] (implied)
>-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
>-V|--virtualsize Size[m|UNIT]
>--vdopool LV_new
>--compression y|n
>--deduplication y|n
>--vdosettings String
>	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>+  Create a VDO LV with VDO pool.
>  lvcreate    --vdopool LV_new -L|--size Size[m|UNIT] VG
>	[ --type vdo ] (implied)
>-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
>-V|--virtualsize Size[m|UNIT]
>--compression y|n
>--deduplication y|n
>--vdosettings String
>	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>+  Create a thin LV, first creating a thin pool for it,
>  where the new thin pool is named by the --thinpool arg.
>  lvcreate    --type thin -V|--virtualsize Size[m|UNIT] -L|--size Size[m|UNIT]    --thinpool LV_new VG
>-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
>-T|--thin
>-c|--chunksize Size[k|UNIT]
>--discards passdown|nopassdown|ignore
>--errorwhenfull y|n
>--pooldatavdo y|n
>--compression y|n
>--deduplication y|n
>--vdosettings String
>--poolmetadatasize Size[m|UNIT]
>--poolmetadataspare y|n
>	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>+  Create a thin LV, first creating a thin pool for it,
>  where the new thin pool is named by --thinpool.
>  lvcreate -V|--virtualsize Size[m|UNIT] -L|--size Size[m|UNIT]    --thinpool LV_new VG
>	[ --type thin ] (implied)
>-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
>-T|--thin
>-c|--chunksize Size[k|UNIT]
>--discards passdown|nopassdown|ignore
>--errorwhenfull y|n
>--pooldatavdo y|n
>--compression y|n
>--deduplication y|n
>--vdosettings String
>--poolmetadatasize Size[m|UNIT]
>--poolmetadataspare y|n
>	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>+  Create a thin LV, first creating a thin pool for it,
>  where the new thin pool is named in the first arg,
>  or the new thin pool name is generated when the first
>  arg is a VG name.
>  lvcreate    --type thin -V|--virtualsize Size[m|UNIT] -L|--size Size[m|UNIT] VG|LV_new
>-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
>-T|--thin
>-c|--chunksize Size[k|UNIT]
>--discards passdown|nopassdown|ignore
>--errorwhenfull y|n
>--pooldatavdo y|n
>--compression y|n
>--deduplication y|n
>--vdosettings String
>--poolmetadatasize Size[m|UNIT]
>--poolmetadataspare y|n
>	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>+  Create a thin LV, first creating a thin pool for it,
>  where the new thin pool is named in the first arg,
>  or the new thin pool name is generated when the first
>  arg is a VG name.
>  lvcreate -T|--thin -V|--virtualsize Size[m|UNIT] -L|--size Size[m|UNIT] VG|LV_new
>	[ --type thin ] (implied)
>-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
>-c|--chunksize Size[k|UNIT]
>--discards passdown|nopassdown|ignore
>--errorwhenfull y|n
>--pooldatavdo y|n
>--compression y|n
>--deduplication y|n
>--vdosettings String
>--poolmetadatasize Size[m|UNIT]
>--poolmetadataspare y|n
>	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>+  Create a thin LV, first creating a thin pool for it.
>  Create a sparse snapshot of a virtual origin LV
>  Chooses type thin or snapshot according to
>  config setting sparse_segtype_default.
>  lvcreate -L|--size Size[m|UNIT] -V|--virtualsize Size[m|UNIT] VG
>	[ --type thin|snapshot ] (implied)
>-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
>-s|--snapshot
>-T|--thin
>-c|--chunksize Size[k|UNIT]
>--discards passdown|nopassdown|ignore
>--errorwhenfull y|n
>--pooldatavdo y|n
>--compression y|n
>--deduplication y|n
>--vdosettings String
>--poolmetadatasize Size[m|UNIT]
>--poolmetadataspare y|n
>	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>  Create a new LV, then attach the specified cachepool
>  which converts the new LV to type cache.
>  lvcreate    --type cache -L|--size Size[m|UNIT]    --cachepool LV VG
>-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
>-H|--cache
>-c|--chunksize Size[k|UNIT]
>--cachemode writethrough|writeback|passthrough
>--cachepolicy String
>--cachesettings String
>--cachemetadataformat auto|1|2
>--poolmetadatasize Size[m|UNIT]
>--poolmetadataspare y|n
>	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>+  Create a new LV, then attach the specified cachepool
>  which converts the new LV to type cache.
>  lvcreate -L|--size Size[m|UNIT]    --cachepool LV VG
>	[ --type cache ] (implied)
>-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
>-H|--cache
>-c|--chunksize Size[k|UNIT]
--cachemode writethrough|writeback|passthrough
--cachepolicy String
--cachesettings String
--cachemetadataformat auto|1|2
	[ COMMON_OPTIONS ]
	[ PV ... ]

<+  Create a cache pool named by the --cachepool arg 
<  (variant, uses --cachepool in place of --name).
<  lvcreate --type cache-pool -L|--size Size[m|UNIT] --cachepool LV_new VG
>+  Create a new LV, then attach the specified cachepool
>  which converts the new LV to type cache.
>  (variant, also use --cachepool).
>  lvcreate    --type cache -L|--size Size[m|UNIT] LV
-l|--extents Number[PERCENT]
>-i|--stripes Number
>-I|--stripesize Size[k|UNIT]
-H|--cache
-c|--chunksize Size[k|UNIT]
<--poolmetadatasize Size[m|UNIT]
<--poolmetadataspare y|n
--cachemode writethrough|writeback|passthrough
--cachepolicy String
--cachesettings String
--cachemetadataformat auto|1|2
>--poolmetadatasize Size[m|UNIT]
>--poolmetadataspare y|n
	[ COMMON_OPTIONS ]
	[ PV ... ]

<+  Create a thin LV in a thin pool.
<  lvcreate --type thin -V|--virtualsize Size[m|UNIT] --thinpool LV_thinpool VG
<-T|--thin
<-c|--chunksize Size[k|UNIT]
<--poolmetadatasize Size[m|UNIT]
<--poolmetadataspare y|n
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<
<+  Create a thin LV in a thin pool named in the first arg 
<  (variant, also see --thinpool for naming pool).
<  lvcreate --type thin -V|--virtualsize Size[m|UNIT] LV_thinpool
<-T|--thin
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<
<  Create a thin LV in a thin pool (infers --type thin).
<  lvcreate -V|--virtualsize Size[m|UNIT] --thinpool LV_thinpool VG
<-T|--thin
<--type thin
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<
<+  Create a thin LV in the thin pool named in the first arg 
<  (variant, infers --type thin, also see --thinpool for 
<  naming pool.)
<  lvcreate -V|--virtualsize Size[m|UNIT] LV_thinpool
<-T|--thin
<--type thin
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<
<+  Create a thin LV that is a snapshot of an existing thin LV.
<  lvcreate --type thin LV_thin
<-T|--thin
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<
<+  Create a thin LV that is a snapshot of an existing thin LV 
<  (infers --type thin).
<  lvcreate -T|--thin LV_thin
<--type thin
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<
<  Create a thin LV that is a snapshot of an existing thin LV 
<  (infers --type thin).
<  lvcreate -s|--snapshot LV_thin
<--type thin
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<
<  Create a thin LV that is a snapshot of an external origin LV.
<  lvcreate --type thin --thinpool LV_thinpool LV
<-T|--thin
<-c|--chunksize Size[k|UNIT]
<--poolmetadatasize Size[m|UNIT]
<--poolmetadataspare y|n
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<
<+  Create a thin LV that is a snapshot of an external origin LV 
<  (infers --type thin).
<  lvcreate -s|--snapshot --thinpool LV_thinpool LV
<--type thin
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<
<  Create a LV that returns VDO when used.
<  lvcreate --type vdo -L|--size Size[m|UNIT] VG
<-l|--extents Number[PERCENT]
<-V|--virtualsize Size[m|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--vdo
<--vdopool LV_new
<--compression y|n
<--deduplication y|n
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<+  Create a VDO LV with VDO pool.
<  lvcreate --vdo -L|--size Size[m|UNIT] VG
<-l|--extents Number[PERCENT]
<-V|--virtualsize Size[m|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--vdopool LV_new
<--compression y|n
<--deduplication y|n
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<+  Create a VDO LV with VDO pool.
<  lvcreate --vdopool LV_new -L|--size Size[m|UNIT] VG
<-l|--extents Number[PERCENT]
<-V|--virtualsize Size[m|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--vdo
<--type vdo
<--compression y|n
<--deduplication y|n
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<  Create a thin LV, first creating a thin pool for it, 
<  where the new thin pool is named by the --thinpool arg.
<  lvcreate --type thin -V|--virtualsize Size[m|UNIT] -L|--size Size[m|UNIT] --thinpool LV_new
<-l|--extents Number[PERCENT]
<-T|--thin
<-c|--chunksize Size[k|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--poolmetadatasize Size[m|UNIT]
<--poolmetadataspare y|n
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<+  Create a thin LV, first creating a thin pool for it, 
<  where the new thin pool is named by the --thinpool arg 
<  (variant, infers --type thin).
<  lvcreate -V|--virtualsize Size[m|UNIT] -L|--size Size[m|UNIT] --thinpool LV_new
<-l|--extents Number[PERCENT]
<-T|--thin
<-c|--chunksize Size[k|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--poolmetadatasize Size[m|UNIT]
<--poolmetadataspare y|n
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<+  Create a thin LV, first creating a thin pool for it, 
<  where the new thin pool is named by the --thinpool arg 
<  (variant, infers --type thin).
<  lvcreate -V|--virtualsize Size[m|UNIT] -L|--size Size[m|UNIT] --thinpool LV_new VG
<-l|--extents Number[PERCENT]
<-T|--thin
<-c|--chunksize Size[k|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--poolmetadatasize Size[m|UNIT]
<--poolmetadataspare y|n
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<+  Create a thin LV, first creating a thin pool for it, 
<  where the new thin pool is named in the first arg, 
<  or the new thin pool name is generated when the first 
<  arg is a VG name.
<  lvcreate --type thin -V|--virtualsize Size[m|UNIT] -L|--size Size[m|UNIT] VG|LV_new
<-l|--extents Number[PERCENT]
<-T|--thin
<-c|--chunksize Size[k|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--poolmetadatasize Size[m|UNIT]
<--poolmetadataspare y|n
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<+  Create a thin LV, first creating a thin pool for it, 
<  where the new thin pool is named in the first arg, 
<  or the new thin pool name is generated when the first 
<  arg is a VG name (variant, infers --type thin).
<  lvcreate -T|--thin -V|--virtualsize Size[m|UNIT] -L|--size Size[m|UNIT] VG|LV_new
<-l|--extents Number[PERCENT]
<-c|--chunksize Size[k|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--poolmetadatasize Size[m|UNIT]
<--poolmetadataspare y|n
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<+  Create a thin LV, first creating a thin pool for it 
<  (infers --type thin). 
<  Create a sparse snapshot of a virtual origin LV 
<  (infers --type snapshot). 
<  Chooses --type thin or --type snapshot according to 
<  config setting sparse_segtype_default.
<  lvcreate -L|--size Size[m|UNIT] -V|--virtualsize Size[m|UNIT] VG
<-l|--extents Number[PERCENT]
<-s|--snapshot
<-c|--chunksize Size[k|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--type snapshot
<--poolmetadatasize Size[m|UNIT]
<--poolmetadataspare y|n
<--discards passdown|nopassdown|ignore
<--errorwhenfull y|n
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<  Create a new LV, then attach the specified cachepool 
<  which converts the new LV to type cache.
<  lvcreate --type cache -L|--size Size[m|UNIT] --cachepool LV_cachepool VG
<-l|--extents Number[PERCENT]
<-H|--cache
<-c|--chunksize Size[k|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--poolmetadatasize Size[m|UNIT]
<--poolmetadataspare y|n
<--cachemode writethrough|writeback|passthrough
<--cachepolicy String
<--cachesettings String
<--cachemetadataformat auto|1|2
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<+  Create a new LV, then attach the specified cachepool 
<  which converts the new LV to type cache 
<  (variant, infers --type cache.)
<  lvcreate -L|--size Size[m|UNIT] --cachepool LV_cachepool VG
<-l|--extents Number[PERCENT]
<-H|--cache
<-c|--chunksize Size[k|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--type cache
<--cachemode writethrough|writeback|passthrough
<--cachepolicy String
<--cachesettings String
<--cachemetadataformat auto|1|2
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<+  Create a new LV, then attach the specified cachepool 
<  which converts the new LV to type cache. 
<  (variant, also use --cachepool).
<  lvcreate --type cache -L|--size Size[m|UNIT] LV_cachepool
<-l|--extents Number[PERCENT]
<-H|--cache
<-c|--chunksize Size[k|UNIT]
<-i|--stripes Number
<-I|--stripesize Size[k|UNIT]
<--poolmetadatasize Size[m|UNIT]
<--poolmetadataspare y|n
<--cachemode writethrough|writeback|passthrough
<--cachepolicy String
<--cachesettings String
<--cachemetadataformat auto|1|2
<	[ COMMON_OPTIONS ]
<	[ PV ... ]
<
<+  When the LV arg is a cachepool, then create a new LV and 
<  attach the cachepool arg to it. 
<  (variant, use --type cache and --cachepool.) 
<  When the LV arg is not a cachepool, then create a new cachepool 
>+  When the LV arg is a cachepool, then create a new LV and
>  attach the cachepool arg to it.
>  (variant, use --type cache and --cachepool.)
>  When the LV arg is not a cachepool, then create a new cachepool
  and attach it to the LV arg (alternative, use lvconvert.)
  lvcreate -H|--cache -L|--size Size[m|UNIT] LV
>	[ --type cache ] (implied)
-l|--extents Number[PERCENT]
-c|--chunksize Size[k|UNIT]
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
--cachemode writethrough|writeback|passthrough
--cachepolicy String
--cachesettings String
--cachemetadataformat auto|1|2
--poolmetadatasize Size[m|UNIT]
--poolmetadataspare y|n
	[ COMMON_OPTIONS ]
	[ PV ... ]

<  Create a new LV, then attach the specified cachevol 
>  Create a new LV, then attach the specified cachevol
  which converts the new LV to type cache.
<  lvcreate --type cache -L|--size Size[m|UNIT] --cachevol LV VG
>  lvcreate    --type cache -L|--size Size[m|UNIT]    --cachevol LV VG
-l|--extents Number[PERCENT]
<-c|--chunksize Size[k|UNIT]
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
>-c|--chunksize Size[k|UNIT]
--cachemode writethrough|writeback|passthrough
--cachepolicy String
--cachesettings String
--cachemetadataformat auto|1|2
	[ COMMON_OPTIONS ]
	[ PV ... ]

<  Create a new LV, then attach a cachevol created from 
<  the specified cache device, which converts the 
>  Create a new LV, then attach a cachevol created from
>  the specified cache device, which converts the
  new LV to type cache.
<  lvcreate --type cache -L|--size Size[m|UNIT] --cachedevice PV VG
>  lvcreate    --type cache -L|--size Size[m|UNIT]    --cachedevice PV VG
-l|--extents Number[PERCENT]
<-c|--chunksize Size[k|UNIT]
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
>-c|--chunksize Size[k|UNIT]
>--cachesize Size[m|UNIT]
--cachemode writethrough|writeback|passthrough
--cachepolicy String
--cachesettings String
--cachemetadataformat auto|1|2
<--cachesize Size[m|UNIT]
	[ COMMON_OPTIONS ]
	[ PV ... ]

<  Create a new LV, then attach the specified cachevol 
>  Create a new LV, then attach the specified cachevol
  which converts the new LV to type writecache.
<  lvcreate --type writecache -L|--size Size[m|UNIT] --cachevol LV VG
>  lvcreate    --type writecache -L|--size Size[m|UNIT]    --cachevol LV VG
-l|--extents Number[PERCENT]
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
--cachesettings String
	[ COMMON_OPTIONS ]
	[ PV ... ]

<  Create a new LV, then attach a cachevol created from 
<  the specified cache device, which converts the 
>  Create a new LV, then attach a cachevol created from
>  the specified cache device, which converts the
  new LV to type writecache.
<  lvcreate --type writecache -L|--size Size[m|UNIT] --cachedevice PV VG
>  lvcreate    --type writecache -L|--size Size[m|UNIT]    --cachedevice PV VG
-l|--extents Number[PERCENT]
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
--cachesize Size[m|UNIT]
--cachesettings String
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Common options for command:
-a|--activate y|n|ay
-A|--autobackup y|n
-C|--contiguous y|n
-M|--persistent y|n
-j|--major Number
-k|--setactivationskip y|n
-K|--ignoreactivationskip
-n|--name String
-p|--permission rw|r
-r|--readahead auto|none|Number
-W|--wipesignatures y|n
-Z|--zero y|n
--addtag Tag
--alloc contiguous|cling|cling_by_tags|normal|anywhere|inherit
>--setautoactivation y|n
--ignoremonitoring
--metadataprofile String
--minor Number
--monitor y|n
--nosync
--noudevsync
<--reportformat basic|json
>--reportformat basic|json|json_std

<+        [ --name String ]
<        The --name option is not required but is typically used.
<        When a name is not specified, a new LV name is generated
<        with the "lvol" prefix and a unique numeric suffix.
>+	[ --name String ]
>	The --name option is not required but is typically used.
>	When a name is not specified, a new LV name is generated
>	with the "lvol" prefix and a unique numeric suffix.`,
      lvremove: `Remove logical volume(s) from the system

  lvremove VG|LV|Tag|Select ...
-A|--autobackup y|n
-f|--force
-S|--select String
--nohistory
--noudevsync
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]`,
      lvrename: `Rename a logical volume

  lvrename VG LV LV_new
	[ COMMON_OPTIONS ]

  lvrename LV LV_new
	[ COMMON_OPTIONS ]

  Common options for command:
-A|--autobackup y|n
--noudevsync
<--reportformat basic|json
>--reportformat basic|json|json_std`,
      lvchange: `Change the attributes of logical volume(s)

<  Change a general LV attribute. 
<  For options listed in parentheses, any one is 
>  Change a general LV attribute.
>  For options listed in parentheses, any one is
  required, after which the others are optional.
  lvchange
	( -C|--contiguous y|n,
	  -p|--permission rw|r,
	  -r|--readahead auto|none|Number,
	  -k|--setactivationskip y|n,
	  -Z|--zero y|n,
	  -M|--persistent n,
	     --addtag Tag,
	     --deltag Tag,
	     --alloc contiguous|cling|cling_by_tags|normal|anywhere|inherit,
	     --compression y|n,
	     --deduplication y|n,
	     --detachprofile,
	     --metadataprofile String,
<	     --profile String,
>	     --setautoactivation y|n,
	     --errorwhenfull y|n,
	     --discards passdown|nopassdown|ignore,
	     --cachemode writethrough|writeback|passthrough,
	     --cachepolicy String,
	     --cachesettings String,
	     --minrecoveryrate Size[k|UNIT],
	     --maxrecoveryrate Size[k|UNIT],
>	     --vdosettings String,
>	     --integritysettings String,
	     --writebehind Number,
	     --writemostly PV[:t|n|y] )
	 VG|LV|Tag|Select ...
-a|--activate y|n|ay
--poll y|n
--monitor y|n
	[ COMMON_OPTIONS ]

<  Resyncronize a mirror or raid LV. 
>  Resynchronize a mirror or raid LV.
  Use to reset 'R' attribute on a not initially synchronized LV.
<  lvchange --resync VG|LV_mirror_raid|Tag|Select ...
>  lvchange    --resync VG|LV|Tag|Select ...
-a|--activate y|n|ay
	[ COMMON_OPTIONS ]

  Resynchronize or check a raid LV.
<  lvchange --syncaction check|repair VG|LV_raid|Tag|Select ...
>  lvchange    --syncaction check|repair VG|LV|Tag|Select ...
	[ COMMON_OPTIONS ]

  Reconstruct data on specific PVs of a raid LV.
<  lvchange --rebuild PV VG|LV_raid|Tag|Select ...
>  lvchange    --rebuild PV VG|LV|Tag|Select ...
	[ COMMON_OPTIONS ]

  Activate or deactivate an LV.
  lvchange -a|--activate y|n|ay VG|LV|Tag|Select ...
-P|--partial
-K|--ignoreactivationskip
--activationmode partial|degraded|complete
--poll y|n
--monitor y|n
--ignorelockingfailure
--sysinit
--readonly
	[ COMMON_OPTIONS ]

  Reactivate an LV using the latest metadata.
<  lvchange --refresh VG|LV|Tag|Select ...
>  lvchange    --refresh VG|LV|Tag|Select ...
-P|--partial
--activationmode partial|degraded|complete
--poll y|n
--monitor y|n
	[ COMMON_OPTIONS ]

  Start or stop monitoring an LV from dmeventd.
<  lvchange --monitor y|n VG|LV|Tag|Select ...
>  lvchange    --monitor y|n VG|LV|Tag|Select ...
	[ COMMON_OPTIONS ]

  Start or stop processing an LV conversion.
<  lvchange --poll y|n VG|LV|Tag|Select ...
>  lvchange    --poll y|n VG|LV|Tag|Select ...
--monitor y|n
	[ COMMON_OPTIONS ]

  Make the minor device number persistent for an LV.
<  lvchange -M|--persistent y --minor Number LV
>  lvchange -M|--persistent y    --minor Number LV
-j|--major Number
-a|--activate y|n|ay
--poll y|n
--monitor y|n
	[ COMMON_OPTIONS ]

  Common options for command:
-A|--autobackup y|n
-f|--force
-S|--select String
--ignoremonitoring
--noudevsync
<--reportformat basic|json
>--reportformat basic|json|json_std`,
      lvconvert: `Change logical volume layout

  Convert LV to linear.
<  lvconvert --type linear LV
>  lvconvert    --type linear LV
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Convert LV to striped.
<  lvconvert --type striped LV
>  lvconvert    --type striped LV
-I|--stripesize Size[k|UNIT]
-R|--regionsize Size[m|UNIT]
-i|--interval Number
--stripes Number
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Convert LV to type mirror (also see type raid1),
<  lvconvert --type mirror LV
>  lvconvert    --type mirror LV
-m|--mirrors [+|-]Number
-I|--stripesize Size[k|UNIT]
-R|--regionsize Size[m|UNIT]
-i|--interval Number
--stripes Number
--mirrorlog core|disk
	[ COMMON_OPTIONS ]
	[ PV ... ]

<  Convert LV to raid or change raid layout 
>  Convert LV to raid or change raid layout
  (a specific raid level must be used, e.g. raid1).
<  lvconvert --type raid LV
>  lvconvert    --type raid LV
-m|--mirrors [+|-]Number
-I|--stripesize Size[k|UNIT]
-R|--regionsize Size[m|UNIT]
-i|--interval Number
--stripes Number
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Convert LV to raid1 or mirror, or change number of mirror images.
  lvconvert -m|--mirrors [+|-]Number LV
-R|--regionsize Size[m|UNIT]
-i|--interval Number
--mirrorlog core|disk
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Convert raid LV to change number of stripe images.
<  lvconvert --stripes Number LV_raid
>  lvconvert    --stripes Number LV
-i|--interval Number
-R|--regionsize Size[m|UNIT]
-I|--stripesize Size[k|UNIT]
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Convert raid LV to change the stripe size.
<  lvconvert -I|--stripesize Size[k|UNIT] LV_raid
>  lvconvert -I|--stripesize Size[k|UNIT] LV
-i|--interval Number
-R|--regionsize Size[m|UNIT]
	[ COMMON_OPTIONS ]

+  Change the region size of an LV.
<  lvconvert -R|--regionsize Size[m|UNIT] LV_raid
>  lvconvert -R|--regionsize Size[m|UNIT] LV
	[ COMMON_OPTIONS ]

  Split images from a raid1 or mirror LV and use them to create a new LV.
<  lvconvert --splitmirrors Number -n|--name LV_new LV_cache_mirror_raid1
>  lvconvert    --splitmirrors Number -n|--name LV_new LV
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Split images from a raid1 LV and track changes to origin for later merge.
<  lvconvert --splitmirrors Number --trackchanges LV_cache_raid1
>  lvconvert    --splitmirrors Number    --trackchanges LV
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Merge LV images that were split from a raid1 LV.
<  lvconvert --mergemirrors VG|LV_linear_raid|Tag ...
>  lvconvert    --mergemirrors VG|LV|Tag ...
	[ COMMON_OPTIONS ]

+  Change the type of mirror log used by a mirror LV.
<  lvconvert --mirrorlog core|disk LV_mirror
>  lvconvert    --mirrorlog core|disk LV
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Convert LV to a thin LV, using the original LV as an external origin.
<  lvconvert --type thin --thinpool LV LV_linear_striped_thin_cache_raid
>  lvconvert    --type thin    --thinpool LV LV
-T|--thin
>-c|--chunksize Size[k|UNIT]
-r|--readahead auto|none|Number
<-c|--chunksize Size[k|UNIT]
>-W|--wipesignatures y|n
-Z|--zero y|n
--originname LV_new
--poolmetadata LV
--poolmetadatasize Size[m|UNIT]
--poolmetadataspare y|n
--metadataprofile String
	[ COMMON_OPTIONS ]
>	[ PV ... ]

<+  Convert LV to a thin LV, using the original LV as an external origin 
<  (infers --type thin).
<  lvconvert -T|--thin --thinpool LV LV_linear_striped_thin_cache_raid
>+  Convert LV to a thin LV, using the original LV as an external origin.
>  lvconvert -T|--thin    --thinpool LV LV
>	[ --type thin ] (implied)
>-c|--chunksize Size[k|UNIT]
-r|--readahead auto|none|Number
<-c|--chunksize Size[k|UNIT]
>-W|--wipesignatures y|n
-Z|--zero y|n
<--type thin
--originname LV_new
--poolmetadata LV
--poolmetadatasize Size[m|UNIT]
--poolmetadataspare y|n
--metadataprofile String
	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>  Convert LV to a thin LV, using LV as thin-pool data volume.
>  lvconvert    --type thin LV
>-T|--thin
>-c|--chunksize Size[k|UNIT]
>-r|--readahead auto|none|Number
>-W|--wipesignatures y|n
>-Z|--zero y|n
>--poolmetadata LV
>--poolmetadatasize Size[m|UNIT]
>--poolmetadataspare y|n
>--metadataprofile String
>	[ COMMON_OPTIONS ]
>	[ PV ... ]
>
>+  Convert LV to a thin LV, using LV as thin-pool data volume.
>  lvconvert -T|--thin LV
>	[ --type thin ] (implied)
>-c|--chunksize Size[k|UNIT]
>-r|--readahead auto|none|Number
>-W|--wipesignatures y|n
>-Z|--zero y|n
>--poolmetadata LV
>--poolmetadatasize Size[m|UNIT]
>--poolmetadataspare y|n
>--metadataprofile String
>	[ COMMON_OPTIONS ]
>	[ PV ... ]

  Attach a cache pool to an LV, converts the LV to type cache.
<  lvconvert --type cache --cachepool LV LV_linear_striped_thinpool_vdo_vdopool_vdopooldata_raid
>  lvconvert    --type cache    --cachepool LV LV
-H|--cache
-Z|--zero y|n
>-c|--chunksize Size[k|UNIT]
-r|--readahead auto|none|Number
<-c|--chunksize Size[k|UNIT]
>-W|--wipesignatures y|n
--cachemetadataformat auto|1|2
--cachemode writethrough|writeback|passthrough
--cachepolicy String
--cachesettings String
--poolmetadata LV
--poolmetadatasize Size[m|UNIT]
--poolmetadataspare y|n
--metadataprofile String
	[ COMMON_OPTIONS ]
>	[ PV ... ]

<+  Attach a cache pool to an LV (infers --type cache).
<  lvconvert -H|--cache --cachepool LV LV_linear_striped_thinpool_vdo_vdopool_vdopooldata_raid
>+  Attach a cache pool to an LV.
>  lvconvert -H|--cache    --cachepool LV LV
>	[ --type cache ] (implied)
-Z|--zero y|n
>-c|--chunksize Size[k|UNIT]
-r|--readahead auto|none|Number
<-c|--chunksize Size[k|UNIT]
<--type cache
>-W|--wipesignatures y|n
--cachemetadataformat auto|1|2
--cachemode writethrough|writeback|passthrough
--cachepolicy String
--cachesettings String
--poolmetadata LV
--poolmetadatasize Size[m|UNIT]
--poolmetadataspare y|n
--metadataprofile String
	[ COMMON_OPTIONS ]
>	[ PV ... ]

  Attach a writecache to an LV, converts the LV to type writecache.
<  lvconvert --type writecache --cachevol LV LV_linear_striped_raid
>  lvconvert    --type writecache    --cachevol LV LV
--cachesettings String
	[ COMMON_OPTIONS ]

  Attach a cache to an LV, converts the LV to type cache.
<  lvconvert --type cache --cachevol LV LV_linear_striped_thinpool_raid
>  lvconvert    --type cache    --cachevol LV LV
-H|--cache
-Z|--zero y|n
-c|--chunksize Size[k|UNIT]
--cachemetadataformat auto|1|2
--cachemode writethrough|writeback|passthrough
--cachepolicy String
--cachesettings String
--poolmetadatasize Size[m|UNIT]
	[ COMMON_OPTIONS ]

+  Attach a cache to an LV, converts the LV to type cache.
<  lvconvert -H|--cache --cachevol LV LV_linear_striped_thinpool_raid
>  lvconvert -H|--cache    --cachevol LV LV
-Z|--zero y|n
-c|--chunksize Size[k|UNIT]
--cachemetadataformat auto|1|2
--cachemode writethrough|writeback|passthrough
--cachepolicy String
--cachesettings String
--poolmetadatasize Size[m|UNIT]
	[ COMMON_OPTIONS ]

  Add a writecache to an LV, using a specified cache device.
<  lvconvert --type writecache --cachedevice PV LV_linear_striped_raid
>  lvconvert    --type writecache    --cachedevice PV LV
--cachesize Size[m|UNIT]
--cachesettings String
	[ COMMON_OPTIONS ]

  Add a cache to an LV, using a specified cache device.
<  lvconvert --type cache --cachedevice PV LV_linear_striped_thinpool_raid
>  lvconvert    --type cache    --cachedevice PV LV
-c|--chunksize Size[k|UNIT]
--cachesize Size[m|UNIT]
--cachesettings String
	[ COMMON_OPTIONS ]

<  Convert LV to type thin-pool.
<  lvconvert --type thin-pool LV_linear_striped_cache_raid
>  Convert LV to type thin-pool (existing data on LV will be erased).
>  lvconvert    --type thin-pool LV
-I|--stripesize Size[k|UNIT]
>-c|--chunksize Size[k|UNIT]
-r|--readahead auto|none|Number
<-c|--chunksize Size[k|UNIT]
>-W|--wipesignatures y|n
-Z|--zero y|n
--stripes Number
--discards passdown|nopassdown|ignore
>--errorwhenfull y|n
>--pooldatavdo y|n
>--compression y|n
>--deduplication y|n
>--vdosettings String
--poolmetadata LV
--poolmetadatasize Size[m|UNIT]
--poolmetadataspare y|n
--metadataprofile String
	[ COMMON_OPTIONS ]
	[ PV ... ]

<  Convert LV to type cache-pool.
<  lvconvert --type cache-pool LV_linear_striped_raid
>  Convert LV to type cache-pool (existing data on LV will be erased).
>  lvconvert    --type cache-pool LV
-Z|--zero y|n
>-c|--chunksize Size[k|UNIT]
-r|--readahead auto|none|Number
<-c|--chunksize Size[k|UNIT]
>-W|--wipesignatures y|n
--cachemetadataformat auto|1|2
--cachemode writethrough|writeback|passthrough
--cachepolicy String
--cachesettings String
--poolmetadata LV
--poolmetadatasize Size[m|UNIT]
--poolmetadataspare y|n
--metadataprofile String
	[ COMMON_OPTIONS ]
	[ PV ... ]

<  Convert LV to type vdopool.
<  lvconvert --type vdo-pool LV_linear_striped_cache_raid
>  Convert LV to type vdopool (existing data on LV will be erased).
>  lvconvert    --type vdo-pool LV
-n|--name LV_new
-V|--virtualsize Size[m|UNIT]
>-r|--readahead auto|none|Number
>-W|--wipesignatures y|n
>-Z|--zero y|n
--compression y|n
--deduplication y|n
>--vdosettings String
>--metadataprofile String
	[ COMMON_OPTIONS ]

<+  Convert LV to type vdopool.
<  lvconvert --vdopool LV_linear_striped_cache_raid
>+  Convert LV to type vdopool (variant: use --type vdo-pool,
>  existing data on LV will be erased).
>  lvconvert    --vdopool LV
>	[ --type vdo-pool ] (implied)
-n|--name LV_new
-V|--virtualsize Size[m|UNIT]
<--type vdo-pool
>-r|--readahead auto|none|Number
>-W|--wipesignatures y|n
>-Z|--zero y|n
--compression y|n
--deduplication y|n
>--vdosettings String
>--metadataprofile String
	[ COMMON_OPTIONS ]

  Detach a cache from an LV.
<  lvconvert --splitcache LV_thinpool_cache_cachepool_vdopool_writecache
>  lvconvert    --splitcache LV
--cachesettings String
	[ COMMON_OPTIONS ]

+  Detach and delete a cache from an LV.
<  lvconvert --uncache LV_thinpool_cache_vdopool_writecache
>  lvconvert    --uncache LV
--cachesettings String
	[ COMMON_OPTIONS ]

+  Swap metadata LV in a thin pool or cache pool (for repair only).
<  lvconvert --swapmetadata --poolmetadata LV LV_thinpool_cachepool
>  lvconvert    --swapmetadata    --poolmetadata LV LV
-c|--chunksize Size[k|UNIT]
	[ COMMON_OPTIONS ]

<+  Merge LV that was split from a mirror (variant, use --mergemirrors). 
<  Merge thin LV into its origin LV (variant, use --mergethin). 
>+  Merge LV that was split from a mirror (variant, use --mergemirrors).
>  Merge thin LV into its origin LV (variant, use --mergethin).
  Merge COW snapshot LV into its origin (variant, use --mergesnapshot).
<  lvconvert --merge VG|LV_linear_striped_snapshot_thin_raid|Tag ...
>  lvconvert    --merge VG|LV|Tag ...
-i|--interval Number
	[ COMMON_OPTIONS ]

  Merge thin LV into its origin LV.
<  lvconvert --mergethin LV_thin ...
>  lvconvert    --mergethin LV ...
	[ COMMON_OPTIONS ]

  Merge COW snapshot LV into its origin.
<  lvconvert --mergesnapshot LV_snapshot ...
>  lvconvert    --mergesnapshot LV ...
-i|--interval Number
	[ COMMON_OPTIONS ]

+  Separate a COW snapshot from its origin LV.
<  lvconvert --splitsnapshot LV_snapshot
>  lvconvert    --splitsnapshot LV
	[ COMMON_OPTIONS ]

<  Combine a former COW snapshot (second arg) with a former 
>  Combine a former COW snapshot (second arg) with a former
  origin LV (first arg) to reverse a splitsnapshot command.
<  lvconvert --type snapshot LV LV_linear_striped
>  lvconvert    --type snapshot LV LV
-s|--snapshot
-c|--chunksize Size[k|UNIT]
-Z|--zero y|n
	[ COMMON_OPTIONS ]

<+  Combine a former COW snapshot (second arg) with a former 
>+  Combine a former COW snapshot (second arg) with a former
  origin LV (first arg) to reverse a splitsnapshot command.
<  lvconvert -s|--snapshot LV LV_linear_striped
>  lvconvert -s|--snapshot LV LV
>	[ --type snapshot ] (implied)
-c|--chunksize Size[k|UNIT]
-Z|--zero y|n
<--type snapshot
	[ COMMON_OPTIONS ]

<  Replace failed PVs in a raid or mirror LV. 
<  Repair a thin pool. 
>  Replace failed PVs in a raid or mirror LV.
>  Repair a thin pool.
  Repair a cache pool.
<  lvconvert --repair LV_thinpool_cache_cachepool_mirror_raid
>  lvconvert    --repair LV
-i|--interval Number
>-k|--setactivationskip y|n
--usepolicies
--poolmetadataspare y|n
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Replace specific PV(s) in a raid LV with another PV.
<  lvconvert --replace PV LV_raid
>  lvconvert    --replace PV LV
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Poll LV to continue conversion.
<  lvconvert --startpoll LV_mirror_raid
>  lvconvert    --startpoll LV
	[ COMMON_OPTIONS ]

<+  Poll LV to continue conversion (also see --startpoll) 
>+  Poll LV to continue conversion (also see --startpoll)
  or waits till conversion/mirror syncing is finished
<  lvconvert LV_mirror_raid
>  lvconvert LV
	[ COMMON_OPTIONS ]

  Add or remove data integrity checksums to raid images.
<  lvconvert --raidintegrity y|n LV_raid
>  lvconvert    --raidintegrity y|n LV
--raidintegritymode String
--raidintegrityblocksize Number
>--integritysettings String
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Common options for command:
-b|--background
-f|--force
--alloc contiguous|cling|cling_by_tags|normal|anywhere|inherit
--noudevsync`,
      lvextend: `Add space to a logical volume

  Extend an LV by a specified size.
  lvextend -L|--size [+]Size[m|UNIT] LV
-l|--extents [+]Number[PERCENT]
-r|--resizefs
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
--poolmetadatasize [+]Size[m|UNIT]
>--fs String
>--fsmode String
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Extend an LV by specified PV extents.
  lvextend LV PV ...
-r|--resizefs
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
>--fs String
>--fsmode String
	[ COMMON_OPTIONS ]

  Extend a pool metadata SubLV by a specified size.
<  lvextend --poolmetadatasize [+]Size[m|UNIT] LV_thinpool
>  lvextend    --poolmetadatasize [+]Size[m|UNIT] LV
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Extend an LV according to a predefined policy.
<  lvextend --usepolicies LV_snapshot_thinpool
>  lvextend    --usepolicies LV
-r|--resizefs
>--fs String
>--fsmode String
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Common options for command:
-A|--autobackup y|n
-f|--force
-m|--mirrors Number
-n|--nofsck
--alloc contiguous|cling|cling_by_tags|normal|anywhere|inherit
--nosync
--noudevsync
<--reportformat basic|json
<--type linear|striped|snapshot|mirror|raid|thin|cache|vdo|thin-pool|cache-pool|vdo-pool
>--reportformat basic|json|json_std
>--type linear|striped|snapshot|raid|mirror|thin|thin-pool|vdo|vdo-pool|cache|cache-pool|writecache`,
      lvreduce: `Reduce the size of a logical volume

  lvreduce -L|--size [-]Size[m|UNIT] LV
-l|--extents [-]Number[PERCENT]
-A|--autobackup y|n
-f|--force
-n|--nofsck
-r|--resizefs
--noudevsync
<--reportformat basic|json
>--reportformat basic|json|json_std
>--fs String
>--fsmode String
	[ COMMON_OPTIONS ]`,
      lvresize: `Resize a logical volume

  Resize an LV by a specified size.
  lvresize -L|--size [+|-]Size[m|UNIT] LV
-l|--extents [+|-]Number[PERCENT]
-r|--resizefs
--poolmetadatasize [+]Size[m|UNIT]
>--fs String
>--fsmode String
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Resize an LV by specified PV extents.
  lvresize LV PV ...
-r|--resizefs
>--fs String
>--fsmode String
	[ COMMON_OPTIONS ]

  Resize a pool metadata SubLV by a specified size.
<  lvresize --poolmetadatasize [+]Size[m|UNIT] LV_thinpool
>  lvresize    --poolmetadatasize [+]Size[m|UNIT] LV
	[ COMMON_OPTIONS ]
	[ PV ... ]

  Common options for command:
-A|--autobackup y|n
-f|--force
-i|--stripes Number
-I|--stripesize Size[k|UNIT]
-n|--nofsck
--alloc contiguous|cling|cling_by_tags|normal|anywhere|inherit
--nosync
--noudevsync
<--reportformat basic|json
<--type linear|striped|snapshot|mirror|raid|thin|cache|vdo|thin-pool|cache-pool|vdo-pool
>--reportformat basic|json|json_std
>--type linear|striped|snapshot|raid|mirror|thin|thin-pool|vdo|vdo-pool|cache|cache-pool|writecache`,
      lvmdiskscan: `List devices that may be used as physical volumes

  lvmdiskscan
-l|--lvmpartition
--readonly
	[ COMMON_OPTIONS ]`,
      lvmconfig: `Display and manipulate configuration information

  lvmconfig
-f|--file String
-l|--list
--atversion String
--typeconfig current|default|diff|full|list|missing|new|profilable|profilable-command|profilable-metadata
--ignoreadvanced
--ignoreunsupported
--ignorelocal
--mergedconfig
--metadataprofile String
--sinceversion String
--showdeprecated
--showunsupported
--validate
>--valuesonly
--withsummary
--withcomments
--withgeneralpreamble
--withlocalpreamble
--withspaces
--unconfigured
--withversions
	[ COMMON_OPTIONS ]
	[ String ... ]`,
      vgconvert: `Change volume group metadata format

  vgconvert VG ...
-f|--force
-M|--metadatatype lvm2
--labelsector Number
--bootloaderareasize Size[m|UNIT]
--pvmetadatacopies 0|1|2
--metadatasize Size[m|UNIT]
<--reportformat basic|json
>--reportformat basic|json|json_std
	[ COMMON_OPTIONS ]`,
      lvmdevices: `Manage the devices file

  Print devices in the devices file.
  lvmdevices
	[ COMMON_OPTIONS ]

  Check the devices file and report incorrect values.
  lvmdevices    --check
--refresh
	[ COMMON_OPTIONS ]

  Update the devices file to fix incorrect values.
  lvmdevices    --update
--delnotfound
--refresh
	[ COMMON_OPTIONS ]

  Add a device to the devices file.
  lvmdevices    --adddev PV
--deviceidtype String
	[ COMMON_OPTIONS ]

  Remove a device from the devices file.
  lvmdevices    --deldev String|PV
--deviceidtype String
	[ COMMON_OPTIONS ]

  Find the device with the given PVID and add it to the devices file.
  lvmdevices    --addpvid String
--deviceidtype String
	[ COMMON_OPTIONS ]

  Remove the devices file entry for the given PVID.
  lvmdevices    --delpvid String
	[ COMMON_OPTIONS ]`,
      vgimportdevices: `Add devices for a VG to the devices file.

  Add devices from specific VGs to the devices file.
  vgimportdevices VG|Tag|Select ...
-S|--select String
--foreign
	[ COMMON_OPTIONS ]

  Add devices from all accessible VGs to the devices file.
  vgimportdevices -a|--all
--foreign
	[ COMMON_OPTIONS ]

  Add devices from root VG to the devices file.
  vgimportdevices    --rootvg
--auto
	[ COMMON_OPTIONS ]

  Common options for command:
--reportformat basic|json|json_std`,
    },
    // for every command
    common: `  Common options for lvm:
-d|--debug
-h|--help
-q|--quiet
-v|--verbose
-y|--yes
-t|--test
--commandprofile String
--config String
--driverloaded y|n
--nolocking
--lockopt String
--longhelp
--profile String
--version`,
    commonRhel: `--devicesfile String
--devices PV
--nohints
--journal String`,
    special: `  Special options for command:
	[ --extents Number[PERCENT] ]
	The --extents option can be used in place of --size.
	The number allows an optional percent suffix.`,
    variables: `  Common variables for lvm:
	Variables in option or position args are capitalized,
	e.g. PV, VG, LV, Size, Number, String, Tag.

	PV
	Physical Volume name, a device path under /dev.
	For commands managing physical extents, a PV positional arg
	generally accepts a suffix indicating a range (or multiple ranges)
	of PEs. When the first PE is omitted, it defaults to the start of
	the device, and when the last PE is omitted it defaults to the end.
	PV[:PE-PE] ... is start and end range (inclusive),
	PV[:PE+PE] ... is start and length range (counting from 0).

	LV
	Logical Volume name. See lvm(8) for valid names. An LV positional
	arg generally includes the VG name and LV name, e.g. VG/LV.
	LV followed by _<type> indicates that an LV of the given type is
	required. (raid represents raid<N> type).
	The _new suffix indicates that the LV name is new.

	Tag
	Tag name. See lvm(8) for information about tag names and using
	tags in place of a VG, LV or PV.

	Select
	Select indicates that a required positional arg can be omitted
	if the --select option is used. No arg appears in this position.

	Size[UNIT]
	Size is an input number that accepts an optional unit.
	Input units are always treated as base two values, regardless of
	capitalization, e.g. 'k' and 'K' both refer to 1024.
	The default input unit is specified by letter, followed by |UNIT.
	UNIT represents other possible input units: BbBsSkKmMgGtTpPeE.
	(This should not be confused with the output control --units,
	where capital letters mean multiple of 1000.)`,
    variablesUbuntu: `  Common variables for lvm:
        Variables in option or position args are capitalized,
        e.g. PV, VG, LV, Size, Number, String, Tag.

        PV
        Physical Volume name, a device path under /dev.
        For commands managing physical extents, a PV positional arg
        generally accepts a suffix indicating a range (or multiple ranges)
        of PEs. When the first PE is omitted, it defaults to the start of
        the device, and when the last PE is omitted it defaults to the end.
        PV[:PE-PE]... is start and end range (inclusive),
        PV[:PE+PE]... is start and length range (counting from 0).

        LV
        Logical Volume name. See lvm(8) for valid names. An LV positional
        arg generally includes the VG name and LV name, e.g. VG/LV.
        LV followed by _<type> indicates that an LV of the given type is
        required. (raid represents raid<N> type).
        The _new suffix indicates that the LV name is new.

        Tag
        Tag name. See lvm(8) for information about tag names and using
        tags in place of a VG, LV or PV.

        Select
        Select indicates that a required positional arg can be omitted
        if the --select option is used. No arg appears in this position.

        Size[UNIT]
        Size is an input number that accepts an optional unit.
        Input units are always treated as base two values, regardless of
        capitalization, e.g. 'k' and 'K' both refer to 1024.
        The default input unit is specified by letter, followed by |UNIT.
        UNIT represents other possible input units: BbBsSkKmMgGtTpPeE.
        (This should not be confused with the output control --units, where
        capital letters mean multiple of 1000.)`,
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
