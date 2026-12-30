package semantic

import gnmipb "github.com/openconfig/gnmi/proto/gnmi"

// ValueKind describes how a gNMI TypedValue is decoded into an Observation
// and whether the Field represents a rate counter or a delete-only entity.
type ValueKind uint8

const (
	KindString ValueKind = iota
	KindEnum
	KindUint
	KindCounter
	KindFloat
	KindBool
	KindStringList
	KindEnumList
	KindEntity
)

// FieldSpec is the single declarative specification for one canonical Field:
// its owning Domain, decode/value kind, nil-value policy, float divisor, and delete rewrite.
type FieldSpec struct {
	Domain        Domain
	Kind          ValueKind
	AllowEmptyNil bool
	Divisor       float64
	DeleteTarget  *Field
}

// ClassifierFunc classifies a joined gNMI path whose first stripped element
// matches its registered YANG root.
type ClassifierFunc func(elems []*gnmipb.PathElem) (Observation, bool)

// NotificationNormalizer normalizes a whole gNMI Notification when a vendor
// model requires cross-update state (e.g. keyless sequential lists).
type NotificationNormalizer func(base Observation, n *gnmipb.Notification) (Result, bool)

func fieldPtr(f Field) *Field { return &f }

var entityDelete = fieldPtr("")

// fieldSpecs is the single source of truth for field decoding, counter
// classification, entity delete scopes, and delete-to-entity rewrites.
var fieldSpecs = map[Field]FieldSpec{
	// DomainInterface: cumulative rate counters.
	RxOctets:        {Domain: DomainInterface, Kind: KindCounter},
	TxOctets:        {Domain: DomainInterface, Kind: KindCounter},
	RxPkts:          {Domain: DomainInterface, Kind: KindCounter},
	TxPkts:          {Domain: DomainInterface, Kind: KindCounter},
	RxErrors:        {Domain: DomainInterface, Kind: KindCounter},
	TxErrors:        {Domain: DomainInterface, Kind: KindCounter},
	RxDiscards:      {Domain: DomainInterface, Kind: KindCounter},
	TxDiscards:      {Domain: DomainInterface, Kind: KindCounter},
	RxFCSErrors:     {Domain: DomainInterface, Kind: KindCounter},
	RxUnicastPkts:   {Domain: DomainInterface, Kind: KindCounter},
	TxUnicastPkts:   {Domain: DomainInterface, Kind: KindCounter},
	RxMulticastPkts: {Domain: DomainInterface, Kind: KindCounter},
	TxMulticastPkts: {Domain: DomainInterface, Kind: KindCounter},
	RxBroadcastPkts: {Domain: DomainInterface, Kind: KindCounter},
	TxBroadcastPkts: {Domain: DomainInterface, Kind: KindCounter},
	RxPausePkts:     {Domain: DomainInterface, Kind: KindCounter},
	TxPausePkts:     {Domain: DomainInterface, Kind: KindCounter},

	// DomainInterface: state, metadata, LAG, and LACP.
	OperStatus:                 {Domain: DomainInterface, Kind: KindEnum},
	AdminStatus:                {Domain: DomainInterface, Kind: KindEnum},
	PortSpeed:                  {Domain: DomainInterface, Kind: KindEnum},
	Description:                {Domain: DomainInterface, Kind: KindString},
	MTU:                        {Domain: DomainInterface, Kind: KindUint},
	IfType:                     {Domain: DomainInterface, Kind: KindEnum},
	CarrierTransitions:         {Domain: DomainInterface, Kind: KindUint},
	AggregateID:                {Domain: DomainInterface, Kind: KindString},
	LagType:                    {Domain: DomainInterface, Kind: KindEnum},
	LagSpeed:                   {Domain: DomainInterface, Kind: KindUint},
	LagMinLinks:                {Domain: DomainInterface, Kind: KindUint},
	LagMembers:                 {Domain: DomainInterface, Kind: KindStringList},
	LACPSyncState:              {Domain: DomainInterface, Kind: KindEnum},
	LACPActivity:               {Domain: DomainInterface, Kind: KindEnum},
	LACPCollecting:             {Domain: DomainInterface, Kind: KindBool},
	LACPDistributing:           {Domain: DomainInterface, Kind: KindBool},
	LACPErrors:                 {Domain: DomainInterface, Kind: KindUint},
	LACPRxErrors:               {Domain: DomainInterface, Kind: KindUint},
	LACPTxErrors:               {Domain: DomainInterface, Kind: KindUint},
	LACPActorSyncTransitions:   {Domain: DomainInterface, Kind: KindUint},
	LACPPartnerSyncTransitions: {Domain: DomainInterface, Kind: KindUint},
	LACPSelected:               {Domain: DomainInterface, Kind: KindBool},
	LACPTimeout:                {Domain: DomainInterface, Kind: KindEnum},
	LACPMember:                 {Domain: DomainInterface, Kind: KindEntity},

	// DomainLLDP: neighbor and local identity leaves.
	LLDPChassisID:          {Domain: DomainLLDP, Kind: KindString},
	LLDPChassisIDType:      {Domain: DomainLLDP, Kind: KindEnum},
	LLDPPortID:             {Domain: DomainLLDP, Kind: KindString},
	LLDPPortIDType:         {Domain: DomainLLDP, Kind: KindEnum},
	LLDPSystemName:         {Domain: DomainLLDP, Kind: KindString},
	LLDPSystemDesc:         {Domain: DomainLLDP, Kind: KindString},
	LLDPPortDesc:           {Domain: DomainLLDP, Kind: KindString},
	LLDPMgmtAddr:           {Domain: DomainLLDP, Kind: KindString},
	LLDPMgmtAddrType:       {Domain: DomainLLDP, Kind: KindString},
	LLDPLastUpdate:         {Domain: DomainLLDP, Kind: KindUint},
	LLDPLocalChassisID:     {Domain: DomainLLDP, Kind: KindString},
	LLDPLocalChassisIDType: {Domain: DomainLLDP, Kind: KindEnum},
	LLDPLocalSystemName:    {Domain: DomainLLDP, Kind: KindString},

	// DomainOptics: transceiver identity, power, bias, thresholds, and alarms.
	OpticPresent:                    {Domain: DomainOptics, Kind: KindString},
	OpticFormFactor:                 {Domain: DomainOptics, Kind: KindEnum},
	OpticVendor:                     {Domain: DomainOptics, Kind: KindString},
	OpticVendorPart:                 {Domain: DomainOptics, Kind: KindString},
	OpticSerial:                     {Domain: DomainOptics, Kind: KindString},
	OpticPMD:                        {Domain: DomainOptics, Kind: KindEnum},
	OpticRxPower:                    {Domain: DomainOptics, Kind: KindFloat},
	OpticTxPower:                    {Domain: DomainOptics, Kind: KindFloat},
	OpticBias:                       {Domain: DomainOptics, Kind: KindFloat},
	OpticRxLOS:                      {Domain: DomainOptics, Kind: KindBool},
	OpticTxFault:                    {Domain: DomainOptics, Kind: KindBool},
	OpticRxCDRLOL:                   {Domain: DomainOptics, Kind: KindBool},
	OpticTemperatureC:               {Domain: DomainOptics, Kind: KindFloat},
	OpticSupplyVoltage:              {Domain: DomainOptics, Kind: KindFloat},
	OpticFECMode:                    {Domain: DomainOptics, Kind: KindEnum},
	OpticFECStatus:                  {Domain: DomainOptics, Kind: KindEnum},
	OpticFECCorrectedBits:           {Domain: DomainOptics, Kind: KindUint},
	OpticFECUncorrectableBlocks:     {Domain: DomainOptics, Kind: KindUint},
	OpticFaultCondition:             {Domain: DomainOptics, Kind: KindBool},
	OpticLaneFECCorrectedBits:       {Domain: DomainOptics, Kind: KindUint},
	OpticLaneFECUncorrectableBlocks: {Domain: DomainOptics, Kind: KindUint},
	OpticRxHighAlarmThreshold:       {Domain: DomainOptics, Kind: KindFloat},
	OpticRxHighWarnThreshold:        {Domain: DomainOptics, Kind: KindFloat},
	OpticRxLowWarnThreshold:         {Domain: DomainOptics, Kind: KindFloat},
	OpticRxLowAlarmThreshold:        {Domain: DomainOptics, Kind: KindFloat},
	OpticTxHighAlarmThreshold:       {Domain: DomainOptics, Kind: KindFloat},
	OpticTxHighWarnThreshold:        {Domain: DomainOptics, Kind: KindFloat},
	OpticTxLowWarnThreshold:         {Domain: DomainOptics, Kind: KindFloat},
	OpticTxLowAlarmThreshold:        {Domain: DomainOptics, Kind: KindFloat},
	OpticRxLowAlarm:                 {Domain: DomainOptics, Kind: KindBool},
	OpticRxLowWarn:                  {Domain: DomainOptics, Kind: KindBool},
	OpticRxHighAlarm:                {Domain: DomainOptics, Kind: KindBool},
	OpticRxHighWarn:                 {Domain: DomainOptics, Kind: KindBool},
	OpticTxLowAlarm:                 {Domain: DomainOptics, Kind: KindBool},
	OpticTxLowWarn:                  {Domain: DomainOptics, Kind: KindBool},
	OpticTxHighAlarm:                {Domain: DomainOptics, Kind: KindBool},
	OpticTxHighWarn:                 {Domain: DomainOptics, Kind: KindBool},

	// DomainISIS: adjacency leaves.
	ISISAdjState:      {Domain: DomainISIS, Kind: KindEnum, DeleteTarget: entityDelete},
	ISISAdjType:       {Domain: DomainISIS, Kind: KindEnum},
	ISISNeighborIPv4:  {Domain: DomainISIS, Kind: KindString},
	ISISNeighborIPv6:  {Domain: DomainISIS, Kind: KindString},
	ISISAreaAddresses: {Domain: DomainISIS, Kind: KindStringList},
	ISISUpTimestamp:   {Domain: DomainISIS, Kind: KindUint},

	// DomainLSDB: LSP leaves and delete-only entity scopes.
	LSDBSequence:           {Domain: DomainLSDB, Kind: KindUint},
	LSDBHostname:           {Domain: DomainLSDB, Kind: KindStringList},
	LSDBRouterID:           {Domain: DomainLSDB, Kind: KindString},
	LSDBSRGBLabel:          {Domain: DomainLSDB, Kind: KindUint},
	LSDBSRFlags:            {Domain: DomainLSDB, Kind: KindStringList},
	LSDBSRAlgorithms:       {Domain: DomainLSDB, Kind: KindStringList},
	LSDBMetric:             {Domain: DomainLSDB, Kind: KindUint},
	LSDBLocalAddrs:         {Domain: DomainLSDB, Kind: KindStringList},
	LSDBNeighborAddrs:      {Domain: DomainLSDB, Kind: KindStringList},
	LSDBAdjSIDFlags:        {Domain: DomainLSDB, Kind: KindStringList, DeleteTarget: fieldPtr(LSDBAdjSID)},
	LSDBAdjSIDWeight:       {Domain: DomainLSDB, Kind: KindUint, DeleteTarget: fieldPtr(LSDBAdjSID)},
	LSDBPrefixSIDFlags:     {Domain: DomainLSDB, Kind: KindStringList, DeleteTarget: fieldPtr(LSDBPrefixSID)},
	LSDBPrefixSIDAlgorithm: {Domain: DomainLSDB, Kind: KindUint, DeleteTarget: fieldPtr(LSDBPrefixSID)},
	LSDBRouterCap:          {Domain: DomainLSDB, Kind: KindEntity},
	LSDBNeighbor:           {Domain: DomainLSDB, Kind: KindEntity},
	LSDBAdjSID:             {Domain: DomainLSDB, Kind: KindEntity},
	LSDBPrefix:             {Domain: DomainLSDB, Kind: KindEntity},
	LSDBPrefixSID:          {Domain: DomainLSDB, Kind: KindEntity},

	// DomainBGP: neighbor, peer-group, and network-instance interface bindings.
	BGPPeerAS:                        {Domain: DomainBGP, Kind: KindUint},
	BGPLocalAS:                       {Domain: DomainBGP, Kind: KindUint},
	BGPPeerType:                      {Domain: DomainBGP, Kind: KindEnum},
	BGPPeerGroup:                     {Domain: DomainBGP, Kind: KindString},
	BGPDescription:                   {Domain: DomainBGP, Kind: KindString, AllowEmptyNil: true},
	BGPSessionState:                  {Domain: DomainBGP, Kind: KindEnum},
	BGPLastEstablished:               {Domain: DomainBGP, Kind: KindUint},
	BGPEstablishedTransitions:        {Domain: DomainBGP, Kind: KindUint},
	BGPUpdatesReceived:               {Domain: DomainBGP, Kind: KindUint},
	BGPUpdatesSent:                   {Domain: DomainBGP, Kind: KindUint},
	BGPNotificationsReceived:         {Domain: DomainBGP, Kind: KindUint},
	BGPNotificationsSent:             {Domain: DomainBGP, Kind: KindUint},
	BGPLastNotifErrorCodeReceived:    {Domain: DomainBGP, Kind: KindEnum},
	BGPLastNotifErrorSubcodeReceived: {Domain: DomainBGP, Kind: KindEnum},
	BGPLastNotifTimeReceived:         {Domain: DomainBGP, Kind: KindUint},
	BGPLastNotifErrorCodeSent:        {Domain: DomainBGP, Kind: KindEnum},
	BGPLastNotifErrorSubcodeSent:     {Domain: DomainBGP, Kind: KindEnum},
	BGPLastNotifTimeSent:             {Domain: DomainBGP, Kind: KindUint},
	BGPQueueInput:                    {Domain: DomainBGP, Kind: KindUint},
	BGPQueueOutput:                   {Domain: DomainBGP, Kind: KindUint},
	BGPNegotiatedHoldTime:            {Domain: DomainBGP, Kind: KindFloat},
	BGPPrefixesReceived:              {Domain: DomainBGP, Kind: KindUint},
	BGPPrefixesAccepted:              {Domain: DomainBGP, Kind: KindUint},
	BGPPrefixesInstalled:             {Domain: DomainBGP, Kind: KindUint},
	BGPPrefixesSent:                  {Domain: DomainBGP, Kind: KindUint},
	BGPAFISActive:                    {Domain: DomainBGP, Kind: KindBool},
	BGPGroupPeerType:                 {Domain: DomainBGP, Kind: KindEnum},
	BGPGroupPeerAS:                   {Domain: DomainBGP, Kind: KindUint},
	BGPGroupPrefixesReceived:         {Domain: DomainBGP, Kind: KindUint},
	BGPGroupPrefixesAccepted:         {Domain: DomainBGP, Kind: KindUint},
	BGPGroupPrefixesInstalled:        {Domain: DomainBGP, Kind: KindUint},
	BGPGroupPrefixesSent:             {Domain: DomainBGP, Kind: KindUint},
	BGPAFISEntity:                    {Domain: DomainBGP, Kind: KindEntity},
	NIInterface:                      {Domain: DomainBGP, Kind: KindString},

	// DomainSystem: device identity.
	SysHostname:            {Domain: DomainSystem, Kind: KindString},
	SysSoftwareVersion:     {Domain: DomainSystem, Kind: KindString},
	SysBootTime:            {Domain: DomainSystem, Kind: KindUint},
	SysCurrentDatetime:     {Domain: DomainSystem, Kind: KindString},
	SysLastConfigTimestamp: {Domain: DomainSystem, Kind: KindUint},

	// DomainHardware: platform component identity and environmental sensors.
	CompEntity:                    {Domain: DomainHardware, Kind: KindEntity},
	CompType:                      {Domain: DomainHardware, Kind: KindEnum},
	CompParent:                    {Domain: DomainHardware, Kind: KindString},
	CompMfgName:                   {Domain: DomainHardware, Kind: KindString},
	CompPartNo:                    {Domain: DomainHardware, Kind: KindString},
	CompSerialNo:                  {Domain: DomainHardware, Kind: KindString},
	CompHardwareVersion:           {Domain: DomainHardware, Kind: KindString},
	CompSoftwareVersion:           {Domain: DomainHardware, Kind: KindString},
	CompFirmwareVersion:           {Domain: DomainHardware, Kind: KindString},
	CompDescription:               {Domain: DomainHardware, Kind: KindString},
	CompLastRebootReason:          {Domain: DomainHardware, Kind: KindEnum},
	CompLastRebootTime:            {Domain: DomainHardware, Kind: KindUint},
	CompRedundantRole:             {Domain: DomainHardware, Kind: KindEnum},
	CompSwitchoverReady:           {Domain: DomainHardware, Kind: KindBool},
	CompLastSwitchoverTime:        {Domain: DomainHardware, Kind: KindUint},
	CompLastSwitchoverReason:      {Domain: DomainHardware, Kind: KindString},
	CompOperStatus:                {Domain: DomainHardware, Kind: KindEnum},
	CompEmpty:                     {Domain: DomainHardware, Kind: KindBool},
	CompEquipFailure:              {Domain: DomainHardware, Kind: KindBool},
	CompEquipMismatch:             {Domain: DomainHardware, Kind: KindBool},
	CompMemoryAvailable:           {Domain: DomainHardware, Kind: KindUint},
	CompMemoryUtilized:            {Domain: DomainHardware, Kind: KindUint},
	CompAllocatedPower:            {Domain: DomainHardware, Kind: KindUint},
	CompUsedPower:                 {Domain: DomainHardware, Kind: KindUint},
	CompTempInstant:               {Domain: DomainHardware, Kind: KindFloat},
	CompTempAvg:                   {Domain: DomainHardware, Kind: KindFloat},
	CompTempMax:                   {Domain: DomainHardware, Kind: KindFloat},
	CompTempAlarm:                 {Domain: DomainHardware, Kind: KindBool},
	CompTempAlarmThreshold:        {Domain: DomainHardware, Kind: KindFloat},
	CompTempDescription:           {Domain: DomainHardware, Kind: KindString},
	CompTempLowAlarmThreshold:     {Domain: DomainHardware, Kind: KindFloat},
	CompTempLowWarnThreshold:      {Domain: DomainHardware, Kind: KindFloat},
	CompTempHighWarnThreshold:     {Domain: DomainHardware, Kind: KindFloat},
	CompTempHighAlarmThreshold:    {Domain: DomainHardware, Kind: KindFloat},
	CompTempHighShutdownThreshold: {Domain: DomainHardware, Kind: KindFloat},
	PSUEnabled:                    {Domain: DomainHardware, Kind: KindBool},
	PSUCapacity:                   {Domain: DomainHardware, Kind: KindFloat},
	PSUInputPower:                 {Domain: DomainHardware, Kind: KindFloat},
	PSUOutputPower:                {Domain: DomainHardware, Kind: KindFloat},
	PSUInputVoltage:               {Domain: DomainHardware, Kind: KindFloat},
	PSUOutputVoltage:              {Domain: DomainHardware, Kind: KindFloat},
	PSUInputCurrent:               {Domain: DomainHardware, Kind: KindFloat},
	PSUOutputCurrent:              {Domain: DomainHardware, Kind: KindFloat},
	PSUSlotEmpty:                  {Domain: DomainHardware, Kind: KindBool},
	PSUNativeState:                {Domain: DomainHardware, Kind: KindString},
	FanSpeedRPM:                   {Domain: DomainHardware, Kind: KindUint},

	// DomainBFD: peer session leaves.
	BFDSessionState:         {Domain: DomainBFD, Kind: KindEnum, DeleteTarget: entityDelete},
	BFDRemoteSessionState:   {Domain: DomainBFD, Kind: KindEnum},
	BFDLocalDiag:            {Domain: DomainBFD, Kind: KindEnum},
	BFDRemoteDiag:           {Domain: DomainBFD, Kind: KindEnum},
	BFDFailureTransitions:   {Domain: DomainBFD, Kind: KindUint},
	BFDLastFailureTime:      {Domain: DomainBFD, Kind: KindUint},
	BFDLocalAddress:         {Domain: DomainBFD, Kind: KindString},
	BFDRemoteAddress:        {Domain: DomainBFD, Kind: KindString},
	BFDSubscribedProtocols:  {Domain: DomainBFD, Kind: KindEnumList},
	BFDRemoteMinRxInterval:  {Domain: DomainBFD, Kind: KindUint},
	BFDDesiredMinTxInterval: {Domain: DomainBFD, Kind: KindUint},
	BFDDetectionMultiplier:  {Domain: DomainBFD, Kind: KindUint},

	// DomainOSPF: OSPFv2 adjacency leaves.
	OSPFAdjState:                  {Domain: DomainOSPF, Kind: KindEnum, DeleteTarget: entityDelete},
	OSPFStateChanges:              {Domain: DomainOSPF, Kind: KindUint},
	OSPFLastEstablished:           {Domain: DomainOSPF, Kind: KindUint},
	OSPFUpSeconds:                 {Domain: DomainOSPF, Kind: KindUint},
	OSPFPriority:                  {Domain: DomainOSPF, Kind: KindUint},
	OSPFDeadTime:                  {Domain: DomainOSPF, Kind: KindUint},
	OSPFRemoteAddress:             {Domain: DomainOSPF, Kind: KindString},
	OSPFDesignatedRouter:          {Domain: DomainOSPF, Kind: KindString},
	OSPFBackupDesignatedRouter:    {Domain: DomainOSPF, Kind: KindString},
	OSPFRetransmissionQueueLength: {Domain: DomainOSPF, Kind: KindUint},

	AlarmID:          {Domain: DomainAlarms, Kind: KindString},
	AlarmResource:    {Domain: DomainAlarms, Kind: KindString},
	AlarmSeverity:    {Domain: DomainAlarms, Kind: KindEnum, DeleteTarget: entityDelete},
	AlarmText:        {Domain: DomainAlarms, Kind: KindString},
	AlarmTypeID:      {Domain: DomainAlarms, Kind: KindEnum},
	AlarmTimeCreated: {Domain: DomainAlarms, Kind: KindUint},

	// DomainResources: device CPU, component CPU, and system/node memory.
	CPUTotalInstant:   {Domain: DomainResources, Kind: KindFloat},
	CPUTotalAvg:       {Domain: DomainResources, Kind: KindFloat},
	CPUTotalMin:       {Domain: DomainResources, Kind: KindFloat},
	CPUTotalMax:       {Domain: DomainResources, Kind: KindFloat},
	CPUUserInstant:    {Domain: DomainResources, Kind: KindFloat},
	CPUUserAvg:        {Domain: DomainResources, Kind: KindFloat},
	CPUUserMin:        {Domain: DomainResources, Kind: KindFloat},
	CPUUserMax:        {Domain: DomainResources, Kind: KindFloat},
	CPUKernelInstant:  {Domain: DomainResources, Kind: KindFloat},
	CPUKernelAvg:      {Domain: DomainResources, Kind: KindFloat},
	CPUKernelMin:      {Domain: DomainResources, Kind: KindFloat},
	CPUKernelMax:      {Domain: DomainResources, Kind: KindFloat},
	CPUIdleInstant:    {Domain: DomainResources, Kind: KindFloat},
	CPUIdleAvg:        {Domain: DomainResources, Kind: KindFloat},
	CPUIdleMin:        {Domain: DomainResources, Kind: KindFloat},
	CPUIdleMax:        {Domain: DomainResources, Kind: KindFloat},
	CPUWaitInstant:    {Domain: DomainResources, Kind: KindFloat},
	CPUWaitAvg:        {Domain: DomainResources, Kind: KindFloat},
	CPUWaitMin:        {Domain: DomainResources, Kind: KindFloat},
	CPUWaitMax:        {Domain: DomainResources, Kind: KindFloat},
	CPUNiceInstant:    {Domain: DomainResources, Kind: KindFloat},
	CPUNiceAvg:        {Domain: DomainResources, Kind: KindFloat},
	CPUNiceMin:        {Domain: DomainResources, Kind: KindFloat},
	CPUNiceMax:        {Domain: DomainResources, Kind: KindFloat},
	CPUSoftIRQInstant: {Domain: DomainResources, Kind: KindFloat},
	CPUSoftIRQAvg:     {Domain: DomainResources, Kind: KindFloat},
	CPUSoftIRQMin:     {Domain: DomainResources, Kind: KindFloat},
	CPUSoftIRQMax:     {Domain: DomainResources, Kind: KindFloat},
	CPUHardIRQInstant: {Domain: DomainResources, Kind: KindFloat},
	CPUHardIRQAvg:     {Domain: DomainResources, Kind: KindFloat},
	CPUHardIRQMin:     {Domain: DomainResources, Kind: KindFloat},
	CPUHardIRQMax:     {Domain: DomainResources, Kind: KindFloat},
	MemPhysical:       {Domain: DomainResources, Kind: KindUint},
	MemReserved:       {Domain: DomainResources, Kind: KindUint},
	MemUsed:           {Domain: DomainResources, Kind: KindUint},
	MemFree:           {Domain: DomainResources, Kind: KindUint},
	CompCPUInstant:    {Domain: DomainResources, Kind: KindFloat},
	CompCPUAvg:        {Domain: DomainResources, Kind: KindFloat},
	CompCPUMin:        {Domain: DomainResources, Kind: KindFloat},
	CompCPUMax:        {Domain: DomainResources, Kind: KindFloat},
	CompCPUEntity:     {Domain: DomainResources, Kind: KindEntity},
	NodeMemTotal:      {Domain: DomainResources, Kind: KindUint},
	NodeMemFree:       {Domain: DomainResources, Kind: KindUint},
	NodeMemFreeApp:    {Domain: DomainResources, Kind: KindUint},
	NodeMemReserved:   {Domain: DomainResources, Kind: KindUint},
	NodeMemEntity:     {Domain: DomainResources, Kind: KindEntity},

	// DomainNTP: OpenConfig system/ntp (+ Arista augments) and IOS-XR native NTP leaves.
	// OpenConfig offset arrives in ns (Divisor: 1e9 -> s) and root-delay/root-dispersion in ms (Divisor: 1e3 -> s).
	NTPEnabled:           {Domain: DomainNTP, Kind: KindBool},
	NTPAuthEnabled:       {Domain: DomainNTP, Kind: KindBool},
	NTPAuthMismatch:      {Domain: DomainNTP, Kind: KindUint},
	NTPSystemPeer:        {Domain: DomainNTP, Kind: KindString},
	NTPSysEntity:         {Domain: DomainNTP, Kind: KindEntity},
	NTPServerAddress:     {Domain: DomainNTP, Kind: KindString},
	NTPPort:              {Domain: DomainNTP, Kind: KindUint},
	NTPVersion:           {Domain: DomainNTP, Kind: KindUint},
	NTPAssociationType:   {Domain: DomainNTP, Kind: KindEnum},
	NTPIburst:            {Domain: DomainNTP, Kind: KindBool},
	NTPPrefer:            {Domain: DomainNTP, Kind: KindBool},
	NTPNetworkInstance:   {Domain: DomainNTP, Kind: KindString},
	NTPStratum:           {Domain: DomainNTP, Kind: KindUint},
	NTPPollInterval:      {Domain: DomainNTP, Kind: KindUint},
	NTPRootDelay:         {Domain: DomainNTP, Kind: KindFloat, Divisor: 1e3},
	NTPRootDispersion:    {Domain: DomainNTP, Kind: KindFloat, Divisor: 1e3},
	NTPOffset:            {Domain: DomainNTP, Kind: KindFloat, Divisor: 1e9},
	NTPServersEntity:     {Domain: DomainNTP, Kind: KindEntity},
	NTPSynced:            {Domain: DomainNTP, Kind: KindBool},
	NTPSysStratum:        {Domain: DomainNTP, Kind: KindUint},
	NTPSysOffset:         {Domain: DomainNTP, Kind: KindFloat},
	NTPSysRootDelay:      {Domain: DomainNTP, Kind: KindFloat},
	NTPSysRootDispersion: {Domain: DomainNTP, Kind: KindFloat},
	NTPIsSysPeer:         {Domain: DomainNTP, Kind: KindBool},
	NTPReachability:      {Domain: DomainNTP, Kind: KindUint},
	NTPPeerStatus:        {Domain: DomainNTP, Kind: KindEnum},

	// DomainQoS: output queue counters/gauges and per-priority PFC counters (KindUint keeps KindCounter exclusive to DomainInterface).
	QoSQueueTransmitPkts:    {Domain: DomainQoS, Kind: KindUint},
	QoSQueueTransmitOctets:  {Domain: DomainQoS, Kind: KindUint},
	QoSQueueDroppedPkts:     {Domain: DomainQoS, Kind: KindUint},
	QoSQueueDroppedOctets:   {Domain: DomainQoS, Kind: KindUint},
	QoSQueueWREDDroppedPkts: {Domain: DomainQoS, Kind: KindUint},
	QoSQueueECNMarkedPkts:   {Domain: DomainQoS, Kind: KindUint},
	QoSQueueMaxLenBytes:     {Domain: DomainQoS, Kind: KindUint},
	QoSQueueAvgLenBytes:     {Domain: DomainQoS, Kind: KindUint},
	QoSQueueEntity:          {Domain: DomainQoS, Kind: KindEntity},
	QoSPFCRxPausePkts:       {Domain: DomainQoS, Kind: KindUint},
	QoSPFCTxPausePkts:       {Domain: DomainQoS, Kind: KindUint},
	QoSPFCWatchdogDetected:  {Domain: DomainQoS, Kind: KindUint},
	QoSPFCWatchdogRestored:  {Domain: DomainQoS, Kind: KindUint},
	QoSPFCEntity:            {Domain: DomainQoS, Kind: KindEntity},

	// DomainPipeline: ASIC/NPU drop, error, control-plane, fabric counters and table/memory resources.
	PipelineDropCounter:         {Domain: DomainPipeline, Kind: KindUint},
	PipelineErrorCounter:        {Domain: DomainPipeline, Kind: KindUint},
	PipelineControlPlaneCounter: {Domain: DomainPipeline, Kind: KindUint},
	PipelineFabricCounter:       {Domain: DomainPipeline, Kind: KindUint},
	PipelineResourceUsed:        {Domain: DomainPipeline, Kind: KindUint},
	PipelineResourceMax:         {Domain: DomainPipeline, Kind: KindUint},
	PipelineResourceUtilPct:     {Domain: DomainPipeline, Kind: KindFloat},
	PipelineComponentEntity:     {Domain: DomainPipeline, Kind: KindEntity},

	// DomainForwarding: network-instance state, AFT sync state, and FIB/AFT summary counts (never full FIB/RIB).
	FwdNIType:               {Domain: DomainForwarding, Kind: KindEnum},
	FwdNIEnabled:            {Domain: DomainForwarding, Kind: KindBool},
	FwdNIRouteDistinguisher: {Domain: DomainForwarding, Kind: KindString, AllowEmptyNil: true},
	FwdNIDescription:        {Domain: DomainForwarding, Kind: KindString, AllowEmptyNil: true},
	FwdAFTStateSynced:       {Domain: DomainForwarding, Kind: KindBool},
	FwdIPv4UnicastEntries:   {Domain: DomainForwarding, Kind: KindUint},
	FwdIPv6UnicastEntries:   {Domain: DomainForwarding, Kind: KindUint},
	FwdMPLSEntries:          {Domain: DomainForwarding, Kind: KindUint},
	FwdNextHopEntries:       {Domain: DomainForwarding, Kind: KindUint},
	FwdNextHopGroupEntries:  {Domain: DomainForwarding, Kind: KindUint},
	FwdMACEntries:           {Domain: DomainForwarding, Kind: KindUint},
	FwdFIBAnomalies:         {Domain: DomainForwarding, Kind: KindUint},
	FwdNIEntity:             {Domain: DomainForwarding, Kind: KindEntity},
	FwdIntfVRFName:          {Domain: DomainForwarding, Kind: KindString},
	FwdIntfVRFID:            {Domain: DomainForwarding, Kind: KindUint},
	FwdIntfVRFEntity:        {Domain: DomainForwarding, Kind: KindEntity},
	FwdEOSRouteBucket:       {Domain: DomainForwarding, Kind: KindUint},

	// DomainEVPN: EVI and Ethernet Segment (ESI) leaves and entity delete markers.
	EVPNVNI:                    {Domain: DomainEVPN, Kind: KindUint},
	EVPNVlan:                   {Domain: DomainEVPN, Kind: KindUint},
	EVPNVrf:                    {Domain: DomainEVPN, Kind: KindString},
	EVPNRouteDistinguisher:     {Domain: DomainEVPN, Kind: KindString, AllowEmptyNil: true},
	EVPNImportRT:               {Domain: DomainEVPN, Kind: KindStringList},
	EVPNExportRT:               {Domain: DomainEVPN, Kind: KindStringList},
	EVPNType2Routes:            {Domain: DomainEVPN, Kind: KindUint},
	EVPNType3Routes:            {Domain: DomainEVPN, Kind: KindUint},
	EVPNType5Routes:            {Domain: DomainEVPN, Kind: KindUint},
	EVPNMacCount:               {Domain: DomainEVPN, Kind: KindUint},
	EVPNIpCount:                {Domain: DomainEVPN, Kind: KindUint},
	EVPNOperState:              {Domain: DomainEVPN, Kind: KindEnum},
	EVPNEntity:                 {Domain: DomainEVPN, Kind: KindEntity},
	EVPNVXLANEnabled:           {Domain: DomainEVPN, Kind: KindBool},
	EVPNESIState:               {Domain: DomainEVPN, Kind: KindEnum},
	EVPNESIDesignatedForwarder: {Domain: DomainEVPN, Kind: KindBool},
	EVPNESIRedundancyMode:      {Domain: DomainEVPN, Kind: KindEnum},
	EVPNESIInterface:           {Domain: DomainEVPN, Kind: KindString},
	EVPNESIEntity:              {Domain: DomainEVPN, Kind: KindEntity},

	// DomainVXLAN: VTI tunnel state, L2/L3 VNI bindings, and remote VTEP membership.
	VXLANOperState:         {Domain: DomainVXLAN, Kind: KindEnum},
	VXLANAdminState:        {Domain: DomainVXLAN, Kind: KindEnum},
	VXLANSourceInterface:   {Domain: DomainVXLAN, Kind: KindString, AllowEmptyNil: true},
	VXLANSourceVTEP:        {Domain: DomainVXLAN, Kind: KindString, AllowEmptyNil: true},
	VXLANUDPPort:           {Domain: DomainVXLAN, Kind: KindUint},
	VXLANTunnelEntity:      {Domain: DomainVXLAN, Kind: KindEntity},
	VXLANVNIVlan:           {Domain: DomainVXLAN, Kind: KindUint},
	VXLANVNIVrf:            {Domain: DomainVXLAN, Kind: KindUint},
	VXLANVNIOperState:      {Domain: DomainVXLAN, Kind: KindEnum},
	VXLANVNIFloodVTEPCount: {Domain: DomainVXLAN, Kind: KindUint},
	VXLANRemoteVTEP:        {Domain: DomainVXLAN, Kind: KindUint},
}

// LookupField returns the specification registered for f.
func LookupField(f Field) (FieldSpec, bool) {
	spec, ok := fieldSpecs[f]
	return spec, ok
}

var (
	rootClassifiers   = map[string][]ClassifierFunc{}
	originNormalizers = map[string]NotificationNormalizer{}
	rootNormalizers   = map[string]NotificationNormalizer{}
)

// RegisterClassifier attaches a path classifier to a top-level YANG root
// element (e.g. "interfaces", "bfd", "network-instances"). Multiple classifiers
// may share a root and are evaluated in registration order.
func RegisterClassifier(root string, fn ClassifierFunc) {
	rootClassifiers[root] = append(rootClassifiers[root], fn)
}

func appendNotificationNormalizer(m map[string]NotificationNormalizer, key string, fn NotificationNormalizer) {
	if prev := m[key]; prev != nil {
		m[key] = func(base Observation, n *gnmipb.Notification) (Result, bool) {
			if res, ok := prev(base, n); ok {
				return res, true
			}
			return fn(base, n)
		}
		return
	}
	m[key] = fn
}

// RegisterNotificationNormalizer registers a whole-notification normalizer
// matched by prefix origin and/or first path element name. Multiple
// registrations for the same origin or root chain in registration order.
func RegisterNotificationNormalizer(origin, root string, fn NotificationNormalizer) {
	if origin != "" {
		appendNotificationNormalizer(originNormalizers, origin, fn)
	}
	if root != "" {
		appendNotificationNormalizer(rootNormalizers, root, fn)
	}
}

func lookupNotificationNormalizer(n *gnmipb.Notification) NotificationNormalizer {
	pfx := n.GetPrefix()
	if orig := pfx.GetOrigin(); orig != "" {
		if fn, ok := originNormalizers[orig]; ok {
			return fn
		}
	}
	if elems := pfx.GetElem(); len(elems) > 0 {
		return rootNormalizers[name(elems[0])]
	}
	if ups := n.GetUpdate(); len(ups) > 0 {
		if elems := ups[0].GetPath().GetElem(); len(elems) > 0 {
			if fn, ok := rootNormalizers[name(elems[0])]; ok {
				return fn
			}
		}
	}
	if dels := n.GetDelete(); len(dels) > 0 {
		if elems := dels[0].GetElem(); len(elems) > 0 {
			if fn, ok := rootNormalizers[name(elems[0])]; ok {
				return fn
			}
		}
	}
	return nil
}
